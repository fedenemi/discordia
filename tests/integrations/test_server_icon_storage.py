"""Local icon adapter cancellation tests against an isolated HTTP origin.

The real transport owns its connections and worker threads. Holding the origin's
responses lets the tests inspect capacity and resource lifetime without changing
production injection points or depending on PostgreSQL.
"""

import asyncio
import threading
from http.client import HTTPConnection

from app.integrations.object_storage import local_cdn_storage
from app.integrations.object_storage.ports import ValidatedServerIcon
from tests.server_icon_fixtures import image_bytes, isolated_icon_origin


async def test_cancelled_local_upload_keeps_its_slot_and_connection_until_http_finishes(
    monkeypatch,
):
    two_started = threading.Event()
    third_started = threading.Event()
    release = threading.Event()
    lock = threading.Lock()
    calls = 0
    connections = []

    class ObservedConnection(HTTPConnection):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.was_closed = False
            self.closed_while_held = False
            connections.append(self)

        def close(self):
            self.was_closed = True
            self.closed_while_held |= not release.is_set()
            super().close()

    def hold_response():
        nonlocal calls
        with lock:
            calls += 1
            if calls == 2:
                two_started.set()
            elif calls == 3:
                third_started.set()
        if not release.wait(timeout=3):
            raise TimeoutError("Test response was never released")

    monkeypatch.setattr(local_cdn_storage, "HTTPConnection", ObservedConnection)
    with isolated_icon_origin() as origin:
        origin.on_upload = hold_response
        storage = local_cdn_storage.LocalCdnServerIconStorage(
            origin.base_url + "/upload",
            origin.base_url + "/server-icons",
            origin.credential,
        )
        icon = ValidatedServerIcon(image_bytes(), "image/png", "png")
        tasks = [asyncio.create_task(storage.upload(icon)) for _ in range(2)]
        try:
            assert await asyncio.to_thread(two_started.wait, 2)
            tasks[0].cancel()
            tasks.append(asyncio.create_task(storage.upload(icon)))
            assert not await asyncio.to_thread(third_started.wait, 0.2)
            assert len(connections) == 2
            assert all(not connection.was_closed for connection in connections)
            assert origin.maximum_active == 2
        finally:
            release.set()
            results = await asyncio.wait_for(
                asyncio.gather(*tasks, return_exceptions=True), timeout=5
            )

        assert isinstance(results[0], asyncio.CancelledError)
        assert results[1].startswith(origin.base_url + "/server-icons/server-")
        assert results[2].startswith(origin.base_url + "/server-icons/server-")
        assert calls == 3
        assert len(origin.requests) == 3
        assert len({path for path, _, _ in origin.requests}) == 3
        assert all(connection.was_closed for connection in connections)
        assert all(not connection.closed_while_held for connection in connections)
