"""Recent metadata must remain recipient-only and never expose private message text."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import uuid4

from fastapi.testclient import TestClient

from app.core.factory import create_app
from app.modules.messages.direct_router import get_direct_service
from app.modules.messages.direct_schemas import DirectActivity, DirectActivityPage
from app.modules.messages.direct_service import DirectError, DirectService


async def test_recent_activity_delegates_only_to_the_recipient_scoped_store():
    user, cursor = uuid4(), uuid4()
    store, users = AsyncMock(), AsyncMock()
    page = DirectActivityPage(items=[], next_cursor=None, lookback_days=30)
    store.recent_activity.return_value = page
    assert await DirectService(store, users).recent_activity(user, 25, cursor) == page
    store.recent_activity.assert_awaited_once_with(user, 25, cursor)
    users.exists.assert_not_called()
    users.allows_contact.assert_not_called()
    store.send.assert_not_called()


def test_recent_activity_http_identity_bounds_privacy_and_empty_state(settings):
    user = uuid4()
    store = AsyncMock()
    item = DirectActivity(
        id=uuid4(),
        conversation_id=uuid4(),
        author_id=uuid4(),
        sequence=9007199254740993,
        created_at=datetime.now(UTC),
    )
    store.recent_activity.return_value = DirectActivityPage(
        items=[item], next_cursor=None, lookback_days=30
    )
    app = create_app(settings)
    app.dependency_overrides[get_direct_service] = lambda: DirectService(store, AsyncMock())
    client = TestClient(app)
    path = "/api/v1/messages/direct-conversations/recent-activity"
    headers = {"X-Discordia-User-Id": str(user)}
    response = client.get(path, headers=headers)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["items"][0]["sequence"] == "9007199254740993"
    assert set(body["items"][0]) == {"id", "conversation_id", "author_id", "sequence", "created_at"}
    assert body["lookback_days"] == 30
    for query in ("limit=0", "limit=51", "limit=abc", "cursor=bad"):
        result = client.get(path + "?" + query, headers=headers)
        assert result.status_code == 422
        assert result.headers["cache-control"] == "no-store"
    assert client.get(path).status_code == 401
    store.recent_activity.return_value = DirectActivityPage(
        items=[], next_cursor=None, lookback_days=30
    )
    assert client.get(path, headers=headers).json()["items"] == []
    store.recent_activity.side_effect = DirectError("invalid_request")
    assert client.get(path + "?cursor=" + str(uuid4()), headers=headers).status_code == 422
