"""Verify directed block policy, bounded views, and both HTTP trust boundaries."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.config import InternalServiceSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.identity.blocks.schemas import (
    BlockedUserSummary,
    ContactDecisionRequest,
    UserBlockListQuery,
)
from app.modules.identity.blocks.service import (
    BlockTargetNotFoundError,
    InvalidUserBlockCursorError,
    SelfBlockError,
    UserBlockRepository,
    block_user,
    decide_private_contact,
    list_user_blocks,
    unblock_user,
)


def _blocked_summary() -> BlockedUserSummary:
    return BlockedUserSummary(
        user_id=uuid4(),
        blocked_at=datetime(2026, 10, 19, tzinfo=UTC),
    )


async def test_self_block_is_rejected_before_persistence() -> None:
    repository = AsyncMock(spec=UserBlockRepository)
    user_id = uuid4()

    with pytest.raises(SelfBlockError):
        await block_user(
            repository,
            blocker_user_id=user_id,
            blocked_user_id=user_id,
        )

    repository.add_block.assert_not_awaited()


async def test_missing_target_is_reported_after_atomic_add_attempt() -> None:
    repository = AsyncMock(spec=UserBlockRepository)
    blocker_user_id = uuid4()
    blocked_user_id = uuid4()
    repository.add_block.return_value = False

    with pytest.raises(BlockTargetNotFoundError):
        await block_user(
            repository,
            blocker_user_id=blocker_user_id,
            blocked_user_id=blocked_user_id,
        )

    repository.add_block.assert_awaited_once_with(blocker_user_id, blocked_user_id)


async def test_unblock_is_idempotently_delegated() -> None:
    repository = AsyncMock(spec=UserBlockRepository)
    blocker_user_id = uuid4()
    blocked_user_id = uuid4()

    await unblock_user(
        repository,
        blocker_user_id=blocker_user_id,
        blocked_user_id=blocked_user_id,
    )

    repository.remove_block.assert_awaited_once_with(blocker_user_id, blocked_user_id)


@pytest.mark.parametrize("blocked", [True, False])
async def test_contact_decision_checks_recipient_owned_direction(blocked: bool) -> None:
    repository = AsyncMock(spec=UserBlockRepository)
    repository.contains.return_value = blocked
    initiator_user_id = uuid4()
    recipient_user_id = uuid4()

    result = await decide_private_contact(
        repository,
        ContactDecisionRequest(
            initiator_user_id=initiator_user_id,
            recipient_user_id=recipient_user_id,
        ),
    )

    assert result.allowed is not blocked
    repository.contains.assert_awaited_once_with(
        blocker_user_id=recipient_user_id,
        blocked_user_id=initiator_user_id,
    )


@pytest.mark.parametrize("size", [0, 1, 2, 3])
async def test_block_list_uses_one_lookahead(size: int) -> None:
    repository = AsyncMock(spec=UserBlockRepository)
    rows = [_blocked_summary() for _ in range(size)]
    repository.list_blocks.return_value = rows

    result = await list_user_blocks(
        repository,
        blocker_user_id=uuid4(),
        query=UserBlockListQuery(limit=2),
    )

    assert result.blocks == rows[:2]
    assert result.next_cursor == (rows[1].user_id if size > 2 else None)


async def test_invalid_block_cursor_stops_page_read() -> None:
    repository = AsyncMock(spec=UserBlockRepository)
    repository.find_cursor.return_value = None

    with pytest.raises(InvalidUserBlockCursorError):
        await list_user_blocks(
            repository,
            blocker_user_id=uuid4(),
            query=UserBlockListQuery(cursor=uuid4()),
        )

    repository.list_blocks.assert_not_awaited()


@pytest.fixture
def blocks_app(settings):
    app = create_app(settings)
    session = AsyncMock()

    async def fake_session():
        yield session

    app.dependency_overrides[get_session] = fake_session
    return app, session


async def test_public_block_uses_only_authenticated_owner(blocks_app) -> None:
    app, _ = blocks_app
    repository = AsyncMock(spec=UserBlockRepository)
    repository.add_block.return_value = True
    blocker_user_id = uuid4()
    target_user_id = uuid4()

    with patch(
        "app.modules.identity.blocks.router.SqlAlchemyUserBlockRepository",
        return_value=repository,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.put(
                f"/api/v1/users/me/blocks/{target_user_id}",
                headers={"X-Discordia-User-Id": str(blocker_user_id)},
            )

    assert response.status_code == 204
    assert response.headers["cache-control"] == "no-store"
    repository.add_block.assert_awaited_once_with(blocker_user_id, target_user_id)


async def test_public_block_rejects_missing_identity_without_database(blocks_app) -> None:
    app, session = blocks_app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.put(f"/api/v1/users/me/blocks/{uuid4()}")

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    session.execute.assert_not_awaited()


async def test_public_self_block_error_is_stable_and_noncacheable(blocks_app) -> None:
    app, _ = blocks_app
    user_id = uuid4()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.put(
            f"/api/v1/users/me/blocks/{user_id}",
            headers={"X-Discordia-User-Id": str(user_id)},
        )

    assert response.status_code == 422
    assert response.json() == {"detail": "Cannot block your own account"}
    assert response.headers["cache-control"] == "no-store"


async def test_public_list_returns_only_minimal_block_projection(blocks_app) -> None:
    app, _ = blocks_app
    repository = AsyncMock(spec=UserBlockRepository)
    row = _blocked_summary()
    repository.list_blocks.return_value = [row]

    with patch(
        "app.modules.identity.blocks.router.SqlAlchemyUserBlockRepository",
        return_value=repository,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.get(
                "/api/v1/users/me/blocks",
                headers={"X-Discordia-User-Id": str(uuid4())},
            )

    assert response.status_code == 200
    assert response.json() == {"blocks": [row.model_dump(mode="json")], "next_cursor": None}
    assert response.headers["cache-control"] == "no-store"


async def test_internal_decision_requires_its_own_service_credential(settings) -> None:
    protected_settings = settings.model_copy(
        update={"internal_service": InternalServiceSettings(credential="internal-test-only")}
    )
    app = create_app(protected_settings)

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post(
            "/internal/v1/contact-decisions",
            content=b"not-json",
            headers={"Content-Type": "application/json"},
        )

    assert response.status_code == 401
    assert response.json()["code"] == "invalid_service"
    assert response.headers["cache-control"] == "no-store"


async def test_internal_decision_returns_only_allowed(blocks_app) -> None:
    app, _ = blocks_app
    repository = AsyncMock(spec=UserBlockRepository)
    repository.contains.return_value = True
    initiator_user_id = uuid4()
    recipient_user_id = uuid4()

    with patch(
        "app.modules.identity.blocks.router.SqlAlchemyUserBlockRepository",
        return_value=repository,
    ):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(
                "/internal/v1/contact-decisions",
                json={
                    "initiator_user_id": str(initiator_user_id),
                    "recipient_user_id": str(recipient_user_id),
                },
            )

    assert response.status_code == 200
    assert response.json() == {"allowed": False}
    assert response.headers["cache-control"] == "no-store"


def test_openapi_documents_additive_block_contract(settings) -> None:
    schema = create_app(settings).openapi()

    assert set(schema["paths"]["/api/v1/users/me/blocks/{target_user_id}"]) >= {
        "get",
        "put",
        "delete",
    }
    assert set(schema["components"]["schemas"]["BlockedUserSummary"]["properties"]) == {
        "user_id",
        "blocked_at",
    }
    request_schema = schema["components"]["schemas"]["ContactDecisionRequest"]
    assert set(request_schema["properties"]) == {"initiator_user_id", "recipient_user_id"}
