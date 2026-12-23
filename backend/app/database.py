import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import HTTPException

from .schemas import HistoryCreate, HistoryPatch, Settings


METADATA = "id, title, operation, options, size_bytes, created_at, updated_at, last_accessed_at, pinned"
ORDER = "pinned DESC, created_at DESC, id DESC"
MAX_HISTORY_ROWS = 2000


def timestamp(value: datetime | None = None) -> str:
    return (value or datetime.now(timezone.utc)).isoformat(timespec="microseconds")


def serialize(row: sqlite3.Row) -> dict:
    result = dict(row)
    result["options"] = json.loads(result["options"])
    result["pinned"] = bool(result["pinned"])
    return result


class Database:
    def __init__(self, path: Path):
        self.path = path

    @contextmanager
    def connect(self, write: bool = False):
        db = sqlite3.connect(self.path, timeout=3)
        db.row_factory = sqlite3.Row
        try:
            if write:
                db.execute("BEGIN IMMEDIATE")
            with db:
                yield db
        finally:
            db.close()

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS settings (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    input TEXT NOT NULL,
                    operation TEXT NOT NULL,
                    options TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    last_accessed_at TEXT NOT NULL,
                    pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1))
                );
                CREATE INDEX IF NOT EXISTS history_pinned_created
                    ON history (pinned DESC, created_at DESC, id DESC);
            """)
            db.execute("INSERT OR IGNORE INTO settings VALUES (1, ?)", (Settings().model_dump_json(),))
        self.cleanup()

    def cleanup(self) -> None:
        with self.connect(write=True) as db:
            self.prune(db, self.settings(db))

    @staticmethod
    def settings(db: sqlite3.Connection) -> Settings:
        return Settings.model_validate_json(db.execute("SELECT value FROM settings WHERE id = 1").fetchone()[0])

    @staticmethod
    def require_enabled(settings: Settings) -> None:
        if settings.privacy_mode or not settings.history_enabled:
            raise HTTPException(403, "History is disabled")

    @staticmethod
    def pinned_usage(db: sqlite3.Connection) -> tuple[int, int]:
        count, size = db.execute(
            "SELECT count(*), coalesce(sum(size_bytes), 0) FROM history WHERE pinned = 1"
        ).fetchone()
        return count, size

    @staticmethod
    def prune(db: sqlite3.Connection, settings: Settings) -> None:
        cutoff = timestamp(datetime.now(timezone.utc) - timedelta(days=settings.retention_days))
        db.execute("DELETE FROM history WHERE pinned = 0 AND (created_at < ? OR size_bytes > ?)",
                   (cutoff, settings.max_document_bytes))
        pinned_count, pinned_size = Database.pinned_usage(db)
        remaining_rows = max(0, MAX_HISTORY_ROWS - pinned_count)
        db.execute("""
            DELETE FROM history WHERE id IN (
                SELECT id FROM history WHERE pinned = 0
                ORDER BY id DESC LIMIT -1 OFFSET ?
            )
        """, (min(settings.max_unpinned, remaining_rows),))
        db.execute("""
            DELETE FROM history WHERE id IN (
                SELECT id FROM (
                    SELECT id, sum(size_bytes) OVER (ORDER BY id DESC) AS cumulative
                    FROM history WHERE pinned = 0
                ) WHERE cumulative > ?
            )
        """, (settings.max_total_bytes - pinned_size,))

    def update_settings(self, updates: dict) -> Settings:
        with self.connect(write=True) as db:
            settings = Settings.model_validate(self.settings(db).model_dump() | updates)
            if settings.privacy_mode:
                settings.history_enabled = False
            if not settings.history_enabled:
                settings.auto_save = False
            _, pinned_size = self.pinned_usage(db)
            if pinned_size > settings.max_total_bytes:
                raise HTTPException(409, "Pinned entries exceed the proposed limit")
            db.execute("UPDATE settings SET value = ? WHERE id = 1", (settings.model_dump_json(),))
            self.prune(db, settings)
            return settings

    def list(self, query: str, limit: int, offset: int) -> dict:
        with self.connect(write=True) as db:
            settings = self.settings(db)
            self.require_enabled(settings)
            self.prune(db, settings)
            where = "WHERE instr(lower(title), lower(?)) > 0 OR instr(lower(operation), lower(?)) > 0"
            params = (query, query)
            total = db.execute(f"SELECT count(*) FROM history {where}", params).fetchone()[0]
            rows = db.execute(
                f"SELECT {METADATA} FROM history {where} ORDER BY {ORDER} LIMIT ? OFFSET ?",
                (*params, limit, offset),
            ).fetchall()
            return {"total": total, "items": [serialize(row) for row in rows]}

    def create(self, document: HistoryCreate) -> dict:
        size = len(document.input.encode("utf-8"))
        with self.connect(write=True) as db:
            settings = self.settings(db)
            self.require_enabled(settings)
            if size > settings.max_document_bytes:
                raise HTTPException(413, "Document exceeds the history size limit")
            pinned_count, pinned_size = self.pinned_usage(db)
            if pinned_count >= MAX_HISTORY_ROWS:
                raise HTTPException(409, "History contains the maximum number of pinned entries")
            if pinned_size + size > settings.max_total_bytes:
                raise HTTPException(409, "The document and pinned entries exceed the history storage limit")
            now = timestamp()
            cursor = db.execute("""
                INSERT INTO history (title, input, operation, options, size_bytes, created_at, updated_at, last_accessed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """, (document.title, document.input, document.operation, document.options.model_dump_json(
                exclude_unset=True
            ), size, now, now, now))
            self.prune(db, settings)
            return serialize(db.execute(f"SELECT {METADATA} FROM history WHERE id = ?", (cursor.lastrowid,)).fetchone())

    def get(self, document_id: int) -> dict:
        with self.connect(write=True) as db:
            settings = self.settings(db)
            self.require_enabled(settings)
            self.prune(db, settings)
            db.execute("UPDATE history SET last_accessed_at = ? WHERE id = ?", (timestamp(), document_id))
            row = db.execute(f"SELECT {METADATA}, input FROM history WHERE id = ?", (document_id,)).fetchone()
            if row is None:
                raise HTTPException(404, "History entry not found")
            return serialize(row)

    def update(self, document_id: int, changes: HistoryPatch) -> dict:
        with self.connect(write=True) as db:
            settings = self.settings(db)
            self.require_enabled(settings)
            self.prune(db, settings)
            row = db.execute("SELECT title, pinned FROM history WHERE id = ?", (document_id,)).fetchone()
            if row is None:
                raise HTTPException(404, "History entry not found")
            updated = changes.model_dump(exclude_unset=True)
            db.execute("UPDATE history SET title = ?, pinned = ?, updated_at = ? WHERE id = ?",
                       (updated.get("title", row["title"]), updated.get("pinned", row["pinned"]), timestamp(), document_id))
            result = serialize(db.execute(f"SELECT {METADATA} FROM history WHERE id = ?", (document_id,)).fetchone())
            self.prune(db, settings)
            return result

    def delete(self, document_id: int) -> None:
        with self.connect(write=True) as db:
            result = db.execute("DELETE FROM history WHERE id = ?", (document_id,))
            if not result.rowcount:
                raise HTTPException(404, "History entry not found")

    def clear(self, include_pinned: bool) -> int:
        with self.connect(write=True) as db:
            return db.execute("DELETE FROM history" if include_pinned else "DELETE FROM history WHERE pinned = 0").rowcount
