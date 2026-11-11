"""Exercise the public search contract through the real authorization service."""

import base64
import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock, Mock
from uuid import UUID, uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from pymongo.errors import AutoReconnect

from app.core.factory import create_app
from app.integrations.channel_access import ChannelAccessUnavailable
from app.integrations.schemas import ChannelVisibilityResponse
from app.modules.messages.deps import get_message_search_service
from app.modules.messages.search import MessageSearchService, SearchUnavailable
from app.modules.messages.search_repository import MongoMessageSearchReader
from app.modules.messages.search_schemas import (
    MessageSearchItem,
    MessageSearchQuery,
    SearchPosition,
)


@pytest.fixture
def search_context():
    server, channel, user, membership = uuid4(), uuid4(), uuid4(), uuid4()
    verifier, reader = AsyncMock(), AsyncMock()
    admission = ChannelVisibilityResponse(
        server_id=server,
        membership_id=membership,
        access_version=1,
        text_channel_ids=[channel],
    )
    verifier.get_server_visibility.return_value = admission
    reader.search.return_value = []
    service = MessageSearchService(reader, verifier)
    app = create_app()
    app.dependency_overrides[get_message_search_service] = lambda: service
    return server, channel, user, admission, reader, verifier, app


def item(server: UUID, channel: UUID, user: UUID, identity: int = 1) -> MessageSearchItem:
    return MessageSearchItem(
        id=UUID(int=identity),
        server_id=server,
        channel_id=channel,
        author_id=user,
        content="Hola",
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
        sequence=identity,
    )


async def request(context, params=None, identity=True):
    server, _, user, _, _, _, app = context
    headers = {"X-Discordia-User-Id": str(user)} if identity else {}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        return await client.get(
            f"/api/v1/messages/servers/{server}/search",
            params=params,
            headers=headers,
        )


@pytest.mark.parametrize("mode", ["text", "author", "combined"])
async def test_filter_modes_are_authorized_before_read_and_return_minimal_contract(
    search_context,
    mode,
):
    server, channel, user, _, reader, verifier, _ = search_context
    reader.search.return_value = [item(server, channel, user)]
    params = {}
    if mode != "author":
        params["q"] = "  Hola  "
    if mode != "text":
        params["author_id"] = str(user)
    response = await request(search_context, params)
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"items", "has_more", "next_cursor"}
    assert set(body["items"][0]) == {
        "id",
        "server_id",
        "channel_id",
        "author_id",
        "content",
        "created_at",
        "edited_at",
        "revision",
        "sequence",
        "attachments",
    }
    assert body["has_more"] is False and body["next_cursor"] is None
    call = reader.search.await_args.args
    assert call[:2] == (server, [channel])
    assert call[2].q == ("Hola" if mode != "author" else None)
    assert call[2].author_id == (user if mode != "text" else None)
    assert verifier.get_server_visibility.await_count == 2
    verifier.get_server_visibility.assert_awaited_with(user, server)


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"q": ""},
        {"q": "   "},
        {"q": "x" * 201},
        {"author_id": "invalid"},
        {"q": "a", "limit": 0},
        {"q": "a", "limit": 101},
        {"q": "a", "cursor": "bad!"},
        {"q": "a", "cursor": "x" * 2049},
        {"q": "a", "unknown": "value"},
    ],
)
async def test_invalid_input_is_rejected_without_dependency_calls(search_context, params):
    response = await request(search_context, params)
    assert response.status_code == 422
    search_context[4].search.assert_not_awaited()
    search_context[5].get_server_visibility.assert_not_awaited()


async def test_missing_identity_never_queries_search(search_context):
    response = await request(search_context, {"q": "hola"}, identity=False)
    assert response.status_code == 401
    search_context[4].search.assert_not_awaited()
    search_context[5].get_server_visibility.assert_not_awaited()


async def test_no_matches_and_zero_visible_channels_are_valid_empty_pages(search_context):
    expected = {"items": [], "has_more": False, "next_cursor": None}
    assert (await request(search_context, {"q": "none"})).json() == expected
    search_context[4].reset_mock()
    search_context[3].text_channel_ids.clear()
    assert (await request(search_context, {"q": "none"})).json() == expected
    search_context[4].search.assert_not_awaited()


@pytest.mark.parametrize("when", ["before", "during"])
async def test_access_denial_never_discloses_results(search_context, when):
    _, _, _, admission, reader, verifier, _ = search_context
    verifier.get_server_visibility.side_effect = [None] if when == "before" else [admission, None]
    response = await request(search_context, {"q": "hola"})
    assert response.status_code == 403
    assert response.json() == {"detail": "Access denied to server"}
    if when == "before":
        reader.search.assert_not_awaited()


@pytest.mark.parametrize("change", ["version", "membership", "channels"])
async def test_changing_authorization_discards_the_entire_page(search_context, change):
    server, channel, user, admission, reader, verifier, _ = search_context
    changed = admission.model_copy(deep=True)
    if change == "version":
        changed.access_version += 1
    elif change == "membership":
        changed.membership_id = uuid4()
    else:
        changed.text_channel_ids = []
    reader.search.return_value = [item(server, channel, user)]
    verifier.get_server_visibility.side_effect = [admission, changed]
    response = await request(search_context, {"q": "hola"})
    assert response.status_code == 503
    assert "Hola" not in response.text and str(channel) not in response.text


@pytest.mark.parametrize("failure", [ChannelAccessUnavailable("private"), TimeoutError("private")])
async def test_provider_errors_are_safe(search_context, failure):
    search_context[5].get_server_visibility.side_effect = failure
    response = await request(search_context, {"q": "hola"})
    assert response.status_code == 503
    assert response.json() == {"detail": "Message search is unavailable"}
    search_context[4].search.assert_not_awaited()


@pytest.mark.parametrize(
    "field,value",
    [
        ("server_id", uuid4()),
        ("next_cursor", "partial"),
        ("access_version", 0),
    ],
)
async def test_incomplete_or_mismatched_admission_fails_closed(search_context, field, value):
    setattr(search_context[3], field, value)
    response = await request(search_context, {"q": "hola"})
    assert response.status_code == 503
    search_context[4].search.assert_not_awaited()


async def test_pagination_uses_last_visible_item_and_reauthorizes_next_request(search_context):
    server, channel, user, admission, reader, verifier, _ = search_context
    reader.search.return_value = [item(server, channel, user, i) for i in [3, 2, 1]]
    first = await request(search_context, {"q": "hola", "limit": 2})
    assert first.status_code == 200
    body = first.json()
    assert [row["id"] for row in body["items"]] == [str(UUID(int=3)), str(UUID(int=2))]
    assert body["has_more"] is True
    query = MessageSearchQuery(q="hola", limit=2)
    pivot = SearchPosition.decode(body["next_cursor"], query.fingerprint(server))
    assert pivot.id == UUID(int=2)
    verifier.get_server_visibility.return_value = admission.model_copy(
        update={"text_channel_ids": []}
    )
    reader.reset_mock()
    second = await request(search_context, {"q": "hola", "cursor": body["next_cursor"]})
    assert second.json() == {"items": [], "has_more": False, "next_cursor": None}
    reader.search.assert_not_awaited()


async def test_cross_filter_cursor_and_malformed_payload_are_rejected(search_context):
    server = search_context[0]
    pivot = SearchPosition(
        scope=MessageSearchQuery(q="other").fingerprint(server),
        created_at=datetime(2026, 1, 1, tzinfo=UTC),
        id=uuid4(),
    )
    for token in [pivot.encode(), base64.urlsafe_b64encode(b"{}").decode()]:
        response = await request(search_context, {"q": "hola", "cursor": token})
        assert response.status_code == 422
    search_context[4].search.assert_not_awaited()


@pytest.mark.parametrize(
    "created_at",
    ["9999-12-31T23:59:59-01:00", "0001-01-01T00:00:00+01:00"],
)
async def test_cursor_utc_overflow_returns_422_before_dependency_calls(search_context, created_at):
    server = search_context[0]
    payload = {
        "version": 1,
        "scope": MessageSearchQuery(q="hola").fingerprint(server),
        "created_at": created_at,
        "id": str(uuid4()),
    }
    token = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")

    response = await request(search_context, {"q": "hola", "cursor": token})

    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid search cursor"}
    search_context[4].search.assert_not_awaited()
    search_context[5].get_server_visibility.assert_not_awaited()


async def test_database_failure_has_safe_public_response(search_context):
    search_context[4].search.side_effect = SearchUnavailable("private mongo details")
    response = await request(search_context, {"q": "hola"})
    assert response.status_code == 503 and "private" not in response.text


async def test_mongo_connection_failure_is_translated_at_adapter_boundary():
    client = AsyncMock()
    client.start_session = Mock(side_effect=AutoReconnect("private provider address"))
    reader = MongoMessageSearchReader(AsyncMock(), client)
    with pytest.raises(SearchUnavailable, match="Message search is unavailable") as caught:
        await reader.search(uuid4(), [uuid4()], MessageSearchQuery(q="hola"), None)
    assert isinstance(caught.value.__cause__, AutoReconnect)
