"""Verify authorized message search and index work against the real replica set."""

import json
import os
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from bson.int64 import Int64
from httpx import ASGITransport, AsyncClient

from app.core.factory import create_app
from app.core.health import _schema_readiness_problem
from app.db.migrations.versions.v0004_message_search import upgrade
from app.integrations.schemas import ChannelVisibilityResponse
from app.modules.messages.deps import get_message_search_service
from app.modules.messages.search import MessageSearchService, SearchAccessDenied
from app.modules.messages.search_repository import (
    SEARCH_PROJECTION,
    SEARCH_SORT,
    MongoMessageSearchReader,
    search_filter,
)
from app.modules.messages.search_schemas import MessageSearchQuery
from tests.integration.test_mongodb import _message_document, _stream_document

pytest_plugins = ["tests.integration.test_mongodb"]
pytestmark = [
    pytest.mark.integration,
    pytest.mark.skipif(
        os.getenv("RUN_MONGODB_INTEGRATION_TESTS") != "1",
        reason="set RUN_MONGODB_INTEGRATION_TESTS=1 for isolated MongoDB",
    ),
]


@pytest.fixture
async def search_data(runtime_database):
    client, db = runtime_database
    server, other_server, public, private, author, other_author = [uuid4() for _ in range(6)]
    now = datetime(2026, 1, 1, tzinfo=UTC)
    rows = []
    identity_base = uuid4().int & ~65535
    for i, text in enumerate(["Hola mundo", "antes HOLA después", "xxholayy", "Árbol", "a.*b"]):
        row = _message_document(
            server_id=server,
            channel_id=public,
            sequence=Int64(i + 1),
            author_id=author,
            content=text,
        )
        row.update(_id=UUID(int=identity_base + i + 1), created_at=now)
        rows.append(row)
    edited = _message_document(
        server_id=server,
        channel_id=public,
        sequence=Int64(6),
        author_id=other_author,
        content="hola edited",
    )
    edited.update(created_at=now + timedelta(seconds=1), edited_at=now, revision=1)
    rows.append(edited)
    deleted = _message_document(
        server_id=server, channel_id=public, sequence=Int64(7), author_id=author, content="removed"
    )
    deleted.update(content=None, revision=1, deleted_at=now, created_at=now)
    rows.append(deleted)
    for scoped_server, channel in [(server, private), (other_server, public)]:
        row = _message_document(
            server_id=scoped_server,
            channel_id=channel,
            sequence=Int64(10),
            author_id=author,
            content="hola secret",
        )
        row.update(created_at=now + timedelta(seconds=2))
        rows.append(row)
    try:
        await db.messages.insert_many(rows)
        yield client, db, server, public, private, author, other_author, rows
    finally:
        await db.messages.delete_many({"server_id": {"$in": [server, other_server]}})
        await db.channel_streams.delete_many({"_id": {"$in": [public, private]}})
        await db.server_streams.delete_many({"_id": server})


@pytest.mark.parametrize(
    "text,by_author,expected",
    [
        ("hola", False, 4),
        (None, True, 5),
        ("hola", True, 3),
        ("absent", False, 0),
        (".*", False, 1),
        ("árbol", False, 1),
        ("arbol", False, 0),
        ("removed", False, 0),
    ],
)
async def test_real_query_matches_literal_current_text_in_authorized_channels(
    search_data,
    text,
    by_author,
    expected,
):
    client, db, server, public, private, author, _, _ = search_data
    reader = MongoMessageSearchReader(db, client)
    query = MessageSearchQuery(q=text, author_id=author if by_author else None)
    rows = await reader.search(server, [public], query, None)
    assert len(rows) == expected
    assert all(row.channel_id == public and row.server_id == server for row in rows)
    assert all("secret" not in row.content and row.channel_id != private for row in rows)
    assert all(row.author_id == author for row in rows) if by_author else True


async def test_http_pages_use_current_scope_and_consistent_date_uuid_order(search_data):
    client, db, server, public, private, author, _, seeded = search_data
    verifier = AsyncMock()
    page = ChannelVisibilityResponse(
        server_id=server, membership_id=uuid4(), access_version=1, text_channel_ids=[public]
    )
    verifier.get_server_visibility.return_value = page
    service = MessageSearchService(MongoMessageSearchReader(db, client), verifier)
    app = create_app()
    app.dependency_overrides[get_message_search_service] = lambda: service
    headers = {"X-Discordia-User-Id": str(uuid4())}
    path = f"/api/v1/messages/servers/{server}/search"
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
        first = await http.get(path, headers=headers, params={"q": "hola", "limit": 2})
        assert first.status_code == 200
        one = first.json()
        assert one["has_more"] is True
        second = await http.get(
            path, headers=headers, params={"q": "hola", "limit": 2, "cursor": one["next_cursor"]}
        )
        two = second.json()
        assert two["has_more"] is False and two["next_cursor"] is None
        ids = [row["id"] for row in one["items"] + two["items"]]
        assert len(set(ids)) == 4
        assert ids[1:] == [str(seeded[i]["_id"]) for i in [2, 1, 0]]
        # A hidden newer match cannot manufacture a cursor or a nonempty page.
        hidden = await http.get(path, headers=headers, params={"q": "secret"})
        assert hidden.json() == {"items": [], "has_more": False, "next_cursor": None}
        page.text_channel_ids.clear()
        revoked = await http.get(
            path, headers=headers, params={"q": "hola", "cursor": one["next_cursor"]}
        )
        assert revoked.json() == {"items": [], "has_more": False, "next_cursor": None}
        verifier.get_server_visibility.return_value = None
        assert (
            await http.get(path, headers=headers, params={"author_id": str(author)})
        ).status_code == 403


async def test_local_terminal_fences_exclude_unpurged_messages(search_data):
    client, db, server, public, _, _, _, _ = search_data
    reader = MongoMessageSearchReader(db, client)
    stream = _stream_document()
    stream.update(
        _id=public, server_id=server, deleted_at=datetime.now(UTC), deletion_event_id=uuid4()
    )
    await db.channel_streams.insert_one(stream)
    assert await reader.search(server, [public], MessageSearchQuery(q="hola"), None) == []
    now = datetime.now(UTC)
    await db.server_streams.insert_one(
        {
            "_id": server,
            "write_guard": uuid4(),
            "last_message_at": None,
            "created_at": now,
            "deleted_at": now,
            "deletion_event_id": uuid4(),
            "history_purged_at": None,
            "purge_event_id": None,
        }
    )
    with pytest.raises(SearchAccessDenied):
        await reader.search(server, [public], MessageSearchQuery(q="hola"), None)


async def test_search_migration_is_repeatable_preserves_documents_and_readiness(
    search_data,
    migration_database,
):
    _, db, server, _, _, _, _, _ = search_data
    _, migration_db = migration_database
    before = await db.messages.find({"server_id": server}).sort("_id", 1).to_list()
    await upgrade(migration_db)
    await upgrade(migration_db)
    assert await db.messages.find({"server_id": server}).sort("_id", 1).to_list() == before
    assert await _schema_readiness_problem(db) is None
    name = "ix_messages_server_created"
    try:
        await migration_db.messages.drop_index(name)
        assert await _schema_readiness_problem(db) == "schema"
    finally:
        await upgrade(migration_db)
    assert await _schema_readiness_problem(db) is None


async def test_search_index_plans_bound_work_for_latest_author_page(runtime_database, capsys):
    _, db = runtime_database
    server, author, other = uuid4(), uuid4(), uuid4()
    channels = [uuid4() for _ in range(20)]
    start = datetime(2026, 1, 1, tzinfo=UTC)
    rows = []
    for i in range(2000):
        row = _message_document(
            server_id=server,
            channel_id=channels[i % 20],
            sequence=Int64(i + 1),
            author_id=author if i % 2 else other,
        )
        row["created_at"] = start + timedelta(milliseconds=i)
        rows.append(row)
    await db.messages.insert_many(rows)
    try:
        for author_id, new_index in [
            (None, "ix_messages_server_created"),
            (author, "ix_messages_server_author_created"),
        ]:
            query = MessageSearchQuery(q="hello", author_id=author_id)
            command = {
                "find": "messages",
                "filter": search_filter(server, channels, query, None),
                "sort": dict(SEARCH_SORT),
                "projection": SEARCH_PROJECTION,
                "limit": 51,
            }
            old = await db.command(
                {
                    "explain": {**command, "hint": "ix_messages_server"},
                    "verbosity": "executionStats",
                },
                codec_options=db.codec_options,
            )
            new = await db.command(
                {"explain": {**command, "hint": new_index}, "verbosity": "executionStats"},
                codec_options=db.codec_options,
            )
            old_work, new_work = old["executionStats"], new["executionStats"]
            assert old_work["nReturned"] == new_work["nReturned"] == 51
            assert old_work["totalDocsExamined"] == 2000
            assert new_work["totalDocsExamined"] == 51
            assert '"SORT"' not in json.dumps(new["queryPlanner"]["winningPlan"], default=str)
            with capsys.disabled():
                print(
                    f"{new_index}: documents examined {old_work['totalDocsExamined']} -> "
                    f"{new_work['totalDocsExamined']} for 51 results"
                )
    finally:
        await db.messages.delete_many({"server_id": server})
