import asyncio
import json
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

from backend.app.config import Config
from backend.app.database import Database
from backend.app.main import create_app


class WorkbenchTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory(dir=Path.cwd() / "backend", prefix=".test-")
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.config = Config(root / "data" / "history.db", root / "dist", max_request_bytes=8192)
        self.config.frontend.mkdir()
        (self.config.frontend / "assets").mkdir()
        (self.config.frontend / "assets" / "app.js").write_text("export {}", encoding="utf-8")
        (self.config.frontend / "index.html").write_text("<h1>Workbench</h1>", encoding="utf-8")
        self.app = create_app(self.config)
        await self.enterAsyncContext(self.app.router.lifespan_context(self.app))

    async def request(self, method, url, payload=None, *, headers=None, chunks=None, app=None, receive_delay=0):
        parsed = urlsplit(url)
        request_headers = {"host": "localhost:8080"}
        body = b""
        if payload is not None:
            body = json.dumps(payload).encode("utf-8")
            request_headers |= {"content-type": "application/json", "content-length": str(len(body))}
        request_headers |= headers or {}
        chunks = iter(chunks if chunks is not None else [(body, False)])
        messages = []

        async def receive():
            if receive_delay:
                await asyncio.sleep(receive_delay)
            chunk = next(chunks, None)
            if chunk is None:
                return {"type": "http.disconnect"}
            body, more = chunk
            return {"type": "http.request", "body": body, "more_body": more}

        async def send(message):
            messages.append(message)

        await (app or self.app)({
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.4"},
            "http_version": "1.1",
            "method": method,
            "scheme": "http",
            "path": parsed.path,
            "raw_path": parsed.path.encode(),
            "query_string": parsed.query.encode(),
            "headers": [(key.encode(), value.encode()) for key, value in request_headers.items()],
            "client": ("127.0.0.1", 10000),
            "server": ("127.0.0.1", 8080),
        }, receive, send)
        start, *rest = messages
        body = b"".join(message.get("body", b"") for message in rest)
        response_headers = dict(start["headers"])
        if response_headers.get(b"content-type", b"").startswith(b"application/json"):
            body = json.loads(body)
        return start["status"], body, response_headers

    async def enable_history(self, **settings):
        status, result, _ = await self.request("PATCH", "/api/settings", {
            "privacy_mode": False, "history_enabled": True, **settings,
        })
        self.assertEqual(status, 200)
        self.assertTrue(result["history_enabled"])

    async def save(self, title, value, **fields):
        return await self.request("POST", "/api/history", {"title": title, "input": value, **fields})

    async def test_lifecycle_health_and_static_headers(self):
        status, metadata, headers = await self.request("GET", "/api/health")
        self.assertEqual((status, metadata), (200, {"status": "ok"}))
        self.assertEqual(headers[b"cache-control"], b"no-store")
        self.assertIn(b"frame-ancestors 'none'", headers[b"content-security-policy"])
        self.assertNotIn(b"unsafe-eval", headers[b"content-security-policy"])
        self.assertTrue(self.config.database.exists())
        status, body, _ = await self.request("GET", "/")
        self.assertEqual((status, body), (200, b"<h1>Workbench</h1>"))
        status, body, _ = await self.request("GET", "/assets/app.js")
        self.assertEqual((status, body), (200, b"export {}"))
        self.assertEqual((await self.request("GET", "/assets/missing.js"))[0], 404)
        self.assertEqual((await self.request("GET", "/openapi.json"))[0], 404)

    async def test_history_is_explicit_and_enforces_privacy(self):
        status, settings, _ = await self.request("GET", "/api/settings")
        self.assertEqual(status, 200)
        self.assertTrue(settings["privacy_mode"])
        self.assertFalse(settings["history_enabled"])
        self.assertEqual((await self.save("Private", '{"private":true}'))[0], 403)
        await self.enable_history(auto_save=True)
        _, record, _ = await self.save("Allowed", '{"example":true}')
        status, updated, _ = await self.request("PATCH", "/api/settings", {"privacy_mode": True})
        self.assertEqual(status, 200)
        self.assertTrue(updated["privacy_mode"])
        self.assertFalse(updated["auto_save"])
        self.assertFalse(updated["history_enabled"])
        self.assertEqual((await self.save("Private", '{"private":true}'))[0], 403)
        self.assertEqual((await self.request("GET", f"/api/history/{record['id']}"))[0], 403)
        self.assertEqual((await self.request("GET", "/api/history"))[0], 403)
        with Database(self.config.database).connect() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM history").fetchone()[0], 1)
        self.assertEqual((await self.request("DELETE", "/api/history?include_pinned=true"))[1], {"deleted": 1})

    async def test_save_search_update_restore_and_reopen(self):
        await self.enable_history()
        original = '{"number":9007199254740993,"number":2,"label":"<section>&"}'
        status, record, _ = await self.save("O'Reilly 100%", original, operation="beautify",
                                            options={"indent": 4, "lineEnding": "CRLF"})
        self.assertEqual(status, 201)
        self.assertNotIn("input", record)
        entry = f"/api/history/{record['id']}"
        self.assertEqual(record["size_bytes"], len(original.encode()))
        await self.save("Different", '{"other":3}')
        _, page, _ = await self.request("GET", "/api/history?q=%27reilly%20100%25&limit=1")
        self.assertEqual(page["total"], 1)
        self.assertEqual(page["items"][0]["id"], record["id"])
        _, page, _ = await self.request("GET", "/api/history?limit=1&offset=1")
        self.assertEqual(page["total"], 2)
        self.assertEqual(len(page["items"]), 1)
        self.assertEqual((await self.request("GET", "/api/history?q=%25"))[1]["total"], 1)
        status, updated, _ = await self.request("PATCH", entry, {"title": "Renamed", "pinned": True})
        self.assertEqual(status, 200)
        self.assertTrue(updated["pinned"])
        recreated = create_app(self.config)
        async with recreated.router.lifespan_context(recreated):
            status, restored, _ = await self.request("GET", entry, app=recreated)
        self.assertEqual(status, 200)
        self.assertEqual(restored["input"], original)
        self.assertEqual(restored["title"], "Renamed")
        self.assertEqual(restored["options"], {"indent": 4, "lineEnding": "CRLF"})
        self.assertGreater(restored["last_accessed_at"], record["last_accessed_at"])
        self.assertEqual((await self.request("DELETE", entry))[0], 204)
        self.assertEqual((await self.request("GET", entry))[0], 404)

    async def test_retention_count_and_pinning(self):
        await self.enable_history(max_unpinned=1, retention_days=1)
        _, pinned, _ = await self.save("Keep", "{}")
        await self.request("PATCH", f"/api/history/{pinned['id']}", {"pinned": True})
        await self.save("Evicted by count", "{}")
        _, old, _ = await self.save("Evicted by age", "{}")
        status, page, _ = await self.request("GET", "/api/history")
        self.assertEqual(status, 200)
        self.assertEqual([item["title"] for item in page["items"]], ["Keep", "Evicted by age"])
        with Database(self.config.database).connect(write=True) as db:
            db.execute("UPDATE history SET created_at = ? WHERE id IN (?, ?)",
                       ("2020-01-01T00:00:00.000000+00:00", old["id"], pinned["id"]))
        _, page, _ = await self.request("GET", "/api/history")
        self.assertEqual([item["title"] for item in page["items"]], ["Keep"])
        await self.save("Clear me", "{}")
        self.assertEqual((await self.request("DELETE", "/api/history"))[1], {"deleted": 1})
        self.assertEqual((await self.request("DELETE", "/api/history?include_pinned=true"))[1], {"deleted": 1})

    async def test_storage_limits_are_utf8_and_transactional(self):
        await self.enable_history(max_document_bytes=6, max_total_bytes=8)
        self.assertEqual((await self.save("Too large", '"🙂x"'))[0], 413)
        _, pin, _ = await self.save("Pinned", '"🙂"')
        self.assertEqual(pin["size_bytes"], 6)
        await self.request("PATCH", f"/api/history/{pin['id']}", {"pinned": True})
        self.assertEqual((await self.save("Over capacity", '"x"'))[0], 409)
        self.assertEqual((await self.request("PATCH", "/api/settings", {"max_total_bytes": 5}))[0], 409)
        self.assertEqual((await self.save("Fits", "{}"))[0], 201)
        self.assertEqual((await self.save("Replaces the unpinned entry", "{}"))[0], 201)
        _, result, _ = await self.request("GET", "/api/history")
        self.assertEqual([item["title"] for item in result["items"]], ["Pinned", "Replaces the unpinned entry"])

    async def test_validation_request_sizes_and_origins(self):
        self.assertEqual((await self.request("GET", "/api/health", headers={"host": "unconfigured.example"}))[0], 400)
        self.assertEqual((await self.request("GET", "/api/settings", headers={"origin": "http://localhost:9988"}))[0], 403)
        self.assertEqual((await self.request("GET", "/api/settings", headers={"sec-fetch-site": "cross-site"}))[0], 403)
        self.assertEqual((await self.request("GET", "/api/settings", headers={"origin": "http://localhost:8080"}))[0], 200)
        self.assertEqual((await self.request("GET", "/api/history?q=" + "x" * 2048))[0], 414)
        self.assertEqual((await self.request("GET", "/api/settings", headers={"x-example": "x" * 8192}))[0], 431)
        headers = {f"x-example-{number}": "x" for number in range(64)}
        self.assertEqual((await self.request("GET", "/api/settings", headers=headers))[0], 431)
        self.assertEqual((await self.request("POST", "/api/history"))[0], 415)
        self.assertEqual((await self.request("POST", "/api/history", {"input": " " * 8192}))[0], 413)
        status, _, _ = await self.request("POST", "/api/history", headers={"content-type": "application/json"},
                                           chunks=[(b" " * 4096, True), (b" " * 4097, False)])
        self.assertEqual(status, 413)
        status, error, _ = await self.request("PATCH", "/api/settings", {"max_unpinned": "Private marker"})
        self.assertEqual(status, 422)
        self.assertNotIn("Private marker", str(error))
        self.assertEqual((await self.request("PATCH", "/api/settings", {"auto_save": None}))[0], 422)
        self.assertEqual((await self.request("GET", "/api/history?offset=-1"))[0], 422)

    async def test_health_uses_configured_host(self):
        config = Config(self.config.database, self.config.frontend, allowed_hosts=frozenset({"workbench.local"}))
        instance = create_app(config)
        async with instance.router.lifespan_context(instance):
            self.assertEqual((await self.request("GET", "/api/health", app=instance))[0], 400)
            status, body, _ = await self.request("GET", "/api/health", headers={"host": "workbench.local"},
                                                  app=instance)
            self.assertEqual((status, body), (200, {"status": "ok"}))

    async def test_body_deadline_applies_to_entire_upload(self):
        instance = create_app(replace(self.config, body_timeout_seconds=0.2))
        async with instance.router.lifespan_context(instance):
            status, _, headers = await self.request(
                "PATCH", "/api/settings", headers={"content-type": "application/json"},
                chunks=[(b'{"privacy_mode":', True), (b"false}", False)],
                app=instance, receive_delay=0.13,
            )
            self.assertEqual(status, 408)
            self.assertEqual(headers[b"connection"], b"close")
            _, settings, _ = await self.request("GET", "/api/settings", app=instance)
            self.assertTrue(settings["privacy_mode"])

    async def test_total_history_cap_preserves_pinned_entries(self):
        with patch("backend.app.database.MAX_HISTORY_ROWS", 2):
            await self.enable_history()
            _, keep, _ = await self.save("Pinned", "{}")
            await self.request("PATCH", f"/api/history/{keep['id']}", {"pinned": True})
            await self.save("Old unpinned", "{}")
            status, new, _ = await self.save("New unpinned", "{}")
            self.assertEqual(status, 201)
            _, page, _ = await self.request("GET", "/api/history")
            self.assertEqual([item["title"] for item in page["items"]], ["Pinned", "New unpinned"])
            await self.request("PATCH", f"/api/history/{new['id']}", {"pinned": True})
            self.assertEqual((await self.save("Over row limit", "{}"))[0], 409)
            _, page, _ = await self.request("GET", "/api/history")
            self.assertEqual(page["total"], 2)
            self.assertTrue(all(item["pinned"] for item in page["items"]))


if __name__ == "__main__":
    unittest.main()
