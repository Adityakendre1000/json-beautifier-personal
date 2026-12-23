import asyncio
import logging
import re
import sqlite3
from contextlib import asynccontextmanager, suppress
from time import monotonic
from typing import Annotated

from fastapi import FastAPI, Path, Query
from fastapi.exceptions import RequestValidationError
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import FileResponse, JSONResponse, Response
from starlette.staticfiles import StaticFiles

from .config import Config
from .database import Database
from .schemas import HistoryCreate, HistoryPatch, Settings


HOST = re.compile(r"(?:\[([\da-fA-F:.]+)\]|([a-zA-Z\d.-]+))(?::\d{1,5})?\Z", re.ASCII)
CSP = (
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "font-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; "
    "base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'"
)
LOG = logging.getLogger(__name__)


class RequestBoundary:
    def __init__(self, app, config: Config):
        self.app = app
        self.config = config
        self.tokens = 160.0
        self.updated = monotonic()

    async def __call__(self, scope, receive, send):
        if scope["type"] == "websocket":
            await send({"type": "websocket.close", "code": 1008})
            return
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        is_api = scope["path"].startswith("/api/")

        async def secure_send(message):
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers["Content-Security-Policy"] = CSP
                headers["X-Content-Type-Options"] = "nosniff"
                headers["X-Frame-Options"] = "DENY"
                headers["Referrer-Policy"] = "no-referrer"
                headers["Cross-Origin-Resource-Policy"] = "same-origin"
                headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
                if is_api or scope["path"] == "/":
                    headers["Cache-Control"] = "no-store"
            await send(message)

        async def reject(status: int, detail: str):
            response = JSONResponse({"detail": detail}, status_code=status)
            if status == 408 and scope["http_version"] in {"1.0", "1.1"}:
                response.headers["Connection"] = "close"
            await response(scope, receive, secure_send)

        if len(scope["query_string"]) > 2048:
            await reject(414, "Query string exceeds the size limit")
            return
        raw_headers = scope["headers"]
        if len(raw_headers) > 64 or sum(len(key) + len(value) for key, value in raw_headers) > 8192:
            await reject(431, "Request headers exceed the size limit")
            return
        headers = Headers(scope=scope)
        authority = headers.get("host", "")
        authority_match = HOST.fullmatch(authority)
        if (len(headers.getlist("host")) != 1 or authority_match is None
                or (authority_match[1] or authority_match[2]).lower() not in self.config.allowed_hosts):
            await reject(400, "Unrecognized host")
            return

        if is_api:
            origin = headers.get("origin")
            if (len(headers.getlist("origin")) > 1
                    or (origin is not None and origin.lower() != f'{scope["scheme"]}://{authority.lower()}')
                    or headers.get("sec-fetch-site") in {"cross-site", "same-site"}):
                await reject(403, "Cross-origin API access is disabled")
                return
            if scope["path"] != "/api/health":
                now = monotonic()
                self.tokens = min(160.0, self.tokens + (now - self.updated) * 40)
                self.updated = now
                if self.tokens < 1:
                    await reject(429, "Too many requests. Retry shortly.")
                    return
                self.tokens -= 1

        if is_api and scope["method"] in {"POST", "PATCH"}:
            content_type = headers.get("content-type", "").split(";", maxsplit=1)[0].strip().lower()
            if content_type != "application/json" or len(headers.getlist("content-type")) != 1:
                await reject(415, "Content-Type must be application/json")
                return
            length = headers.get("content-length")
            if length is not None:
                if not re.fullmatch(r"[0-9]{1,10}", length) or len(headers.getlist("content-length")) != 1:
                    await reject(400, "Invalid Content-Length")
                    return
                if int(length) > self.config.max_request_bytes:
                    await reject(413, "Request exceeds the size limit")
                    return
            body = bytearray()
            try:
                async with asyncio.timeout(self.config.body_timeout_seconds):
                    while True:
                        message = await receive()
                        if message["type"] == "http.disconnect":
                            return
                        chunk = message.get("body", b"")
                        if len(body) + len(chunk) > self.config.max_request_bytes:
                            body = None
                            break
                        body.extend(chunk)
                        if not message.get("more_body", False):
                            break
            except TimeoutError:
                await reject(408, "Request body did not arrive in time")
                return
            if body is None:
                await reject(413, "Request exceeds the size limit")
                return

            async def bounded_receive():
                nonlocal body
                if body is None:
                    return await receive()
                payload, body = bytes(body), None
                return {"type": "http.request", "body": payload, "more_body": False}

            await self.app(scope, bounded_receive, secure_send)
        else:
            await self.app(scope, receive, secure_send)


DocumentID = Annotated[int, Path(ge=1, le=2**63 - 1)]


def create_app(config: Config | None = None) -> FastAPI:
    config = config or Config.from_env()
    db = Database(config.database)

    async def maintain_history():
        while True:
            await asyncio.sleep(15 * 60)
            try:
                await run_in_threadpool(db.cleanup)
            except sqlite3.Error:
                LOG.warning("History cleanup could not complete")

    @asynccontextmanager
    async def lifespan(app):
        await run_in_threadpool(db.initialize)
        cleanup = asyncio.create_task(maintain_history())
        try:
            yield
        finally:
            cleanup.cancel()
            with suppress(asyncio.CancelledError):
                await cleanup

    app = FastAPI(
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        strict_content_type=True,
        telemetry={"tracing": False, "metrics": False, "logs": False, "auto_configure": False},
    )
    app.add_middleware(RequestBoundary, config=config)

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        return JSONResponse({"detail": "Invalid request values or JSON body"}, status_code=422)

    @app.exception_handler(sqlite3.Error)
    async def storage_unavailable(request, exc):
        return JSONResponse({"detail": "History storage is unavailable"}, status_code=503)

    @app.exception_handler(RecursionError)
    async def request_too_nested(request, exc):
        return JSONResponse({"detail": "Request is nested too deeply"}, status_code=422)

    @app.get("/api/health")
    def health():
        with db.connect() as conn:
            conn.execute("SELECT id FROM settings WHERE id = 1").fetchone()
        return {"status": "ok"}

    @app.get("/api/settings")
    def get_settings() -> Settings:
        with db.connect() as conn:
            return db.settings(conn)

    @app.patch("/api/settings")
    def update_settings(settings: Settings) -> Settings:
        return db.update_settings(settings.model_dump(exclude_unset=True))

    @app.get("/api/history")
    def history(q: Annotated[str, Query(max_length=120)] = "",
                limit: Annotated[int, Query(ge=1, le=100)] = 30,
                offset: Annotated[int, Query(ge=0, le=100_000)] = 0):
        return db.list(q, limit, offset)

    @app.post("/api/history", status_code=201)
    def save(document: HistoryCreate):
        return db.create(document)

    @app.get("/api/history/{document_id}")
    def restore(document_id: DocumentID):
        return db.get(document_id)

    @app.patch("/api/history/{document_id}")
    def update(document_id: DocumentID, changes: HistoryPatch):
        return db.update(document_id, changes)

    @app.delete("/api/history/{document_id}", status_code=204)
    def delete(document_id: DocumentID):
        db.delete(document_id)
        return Response(status_code=204)

    @app.delete("/api/history")
    def clear(include_pinned: bool = False):
        return {"deleted": db.clear(include_pinned)}

    @app.get("/", include_in_schema=False)
    def index():
        path = config.frontend / "index.html"
        if not path.is_file():
            return JSONResponse({"detail": "Frontend assets have not been built"}, status_code=503)
        return FileResponse(path)

    app.mount("/assets", StaticFiles(directory=config.frontend / "assets", check_dir=False))
    return app


app = create_app()
