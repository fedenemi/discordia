"""Unit tests for authorized, versioned channel metadata updates."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError

from app.modules.community.schemas import UpdateChannelRequest
from app.modules.community.service import update_channel


def _channel(
    server_id: UUID,
    *,
    channel_id: UUID | None = None,
    category_id: UUID | None = None,
    name: str = "general",
    topic: str = "General discussion",
    version: int = 1,
) -> SimpleNamespace:
    return SimpleNamespace(
        id=channel_id or uuid4(),
        server_id=server_id,
        category_id=category_id,
        name=name,
        kind="text",
        topic=topic,
        position=0,
        version=version,
        created_at=datetime.now(UTC),
    )


def _manager(server_id: UUID, error: HTTPException | None = None):
    """Patch the shared server-lock and authorization boundary for service tests."""
    return patch(
        "app.modules.community.service.require_channel_manager",
        new_callable=AsyncMock,
        return_value=SimpleNamespace(id=server_id, order_version=3),
        side_effect=error,
    )


@pytest.mark.parametrize(
    ("payload", "updated_name", "updated_topic"),
    [
        ({"topic": "Updated topic", "version": 1}, "general", "Updated topic"),
        ({"name": "announcements", "version": 1}, "announcements", "General discussion"),
        ({"topic": "", "version": 1}, "general", ""),
    ],
)
async def test_updates_name_or_topic_and_returns_the_new_version(
    payload: dict[str, object], updated_name: str, updated_topic: str
) -> None:
    session = AsyncMock()
    user_id, server_id, channel_id = uuid4(), uuid4(), uuid4()
    current = _channel(server_id, channel_id=channel_id)
    updated = _channel(
        server_id,
        channel_id=channel_id,
        name=updated_name,
        topic=updated_topic,
        version=2,
    )

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(False, {"manage_channels"}),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=current,
        ),
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "app.modules.community.repository.update_channel",
            new_callable=AsyncMock,
            return_value=updated,
        ) as update,
    ):
        response = await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest.model_validate(payload),
        )

    assert response.name == updated_name
    assert response.topic == updated_topic
    assert response.version == 2
    update.assert_awaited_once()
    assert update.await_args.args == (session,)
    assert update.await_args.kwargs["server_id"] == server_id
    assert update.await_args.kwargs["channel_id"] == channel_id
    assert update.await_args.kwargs["expected_version"] == 1
    assert update.await_args.kwargs["name"] == payload.get("name")
    assert update.await_args.kwargs["topic"] == payload.get("topic")
    session.commit.assert_awaited_once()


async def test_moves_a_channel_to_a_valid_category() -> None:
    session = AsyncMock()
    user_id, server_id, channel_id = uuid4(), uuid4(), uuid4()
    source_category_id, destination_category_id = uuid4(), uuid4()
    current = _channel(
        server_id,
        channel_id=channel_id,
        category_id=source_category_id,
    )
    moved = _channel(
        server_id,
        channel_id=channel_id,
        category_id=destination_category_id,
        version=2,
    )

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(False, {"manage_channels"}),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=current,
        ),
        patch(
            "app.modules.community.repository.find_category_by_id",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=destination_category_id),
        ) as find_category,
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
            return_value=None,
        ) as find_name,
        patch(
            "app.modules.community.repository.update_channel",
            new_callable=AsyncMock,
            return_value=moved,
        ) as update,
    ):
        response = await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest(category_id=destination_category_id, version=1),
        )

    assert response.category_id == destination_category_id
    assert response.version == 2
    find_category.assert_awaited_once_with(session, server_id, destination_category_id)
    find_name.assert_awaited_once_with(session, server_id, destination_category_id, "general")
    assert update.await_args.kwargs["category_id"] == destination_category_id
    session.commit.assert_awaited_once()


async def test_moves_a_channel_to_general_with_explicit_null() -> None:
    session = AsyncMock()
    user_id, server_id, channel_id, category_id = uuid4(), uuid4(), uuid4(), uuid4()
    current = _channel(server_id, channel_id=channel_id, category_id=category_id)
    moved = _channel(server_id, channel_id=channel_id, category_id=None, version=2)

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(True, set()),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=current,
        ),
        patch(
            "app.modules.community.repository.find_category_by_id",
            new_callable=AsyncMock,
        ) as find_category,
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
            return_value=None,
        ) as find_name,
        patch(
            "app.modules.community.repository.update_channel",
            new_callable=AsyncMock,
            return_value=moved,
        ) as update,
    ):
        response = await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest(category_id=None, version=1),
        )

    assert response.category_id is None
    find_category.assert_not_awaited()
    find_name.assert_awaited_once_with(session, server_id, None, "general")
    assert "category_id" in update.await_args.kwargs
    assert update.await_args.kwargs["category_id"] is None
    session.commit.assert_awaited_once()


async def test_rejects_a_missing_or_cross_server_destination_category() -> None:
    session = AsyncMock()
    user_id, server_id, channel_id = uuid4(), uuid4(), uuid4()
    destination_category_id = uuid4()

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(False, {"administrator"}),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=_channel(server_id, channel_id=channel_id),
        ),
        patch(
            "app.modules.community.repository.find_category_by_id",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
        ) as find_name,
        patch(
            "app.modules.community.repository.update_channel",
            new_callable=AsyncMock,
        ) as update,
        pytest.raises(HTTPException) as error,
    ):
        await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest(category_id=destination_category_id, version=1),
        )

    assert error.value.status_code == 404
    assert error.value.detail == "Category not found"
    find_name.assert_not_awaited()
    update.assert_not_awaited()


async def test_rejects_duplicate_name_in_the_destination_category() -> None:
    session = AsyncMock()
    user_id, server_id, channel_id = uuid4(), uuid4(), uuid4()
    destination_category_id = uuid4()
    duplicate = _channel(
        server_id,
        category_id=destination_category_id,
        name="general",
    )

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(True, set()),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=_channel(server_id, channel_id=channel_id),
        ),
        patch(
            "app.modules.community.repository.find_category_by_id",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=destination_category_id),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
            return_value=duplicate,
        ),
        patch(
            "app.modules.community.repository.update_channel",
            new_callable=AsyncMock,
        ) as update,
        pytest.raises(HTTPException) as error,
    ):
        await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest(category_id=destination_category_id, version=1),
        )

    assert error.value.status_code == 409
    assert error.value.detail == "Channel name already exists in this scope"
    update.assert_not_awaited()


async def test_rejects_duplicate_name_within_the_same_category() -> None:
    session = AsyncMock()
    user_id, server_id, channel_id, category_id = uuid4(), uuid4(), uuid4(), uuid4()
    current = _channel(server_id, channel_id=channel_id, category_id=category_id)
    duplicate = _channel(server_id, category_id=category_id, name="announcements")

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(True, set()),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=current,
        ),
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
            return_value=duplicate,
        ) as find_name,
        patch("app.modules.community.repository.update_channel", new_callable=AsyncMock) as update,
        pytest.raises(HTTPException) as error,
    ):
        await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest(name="announcements", version=1),
        )

    assert error.value.status_code == 409
    assert error.value.detail == "Channel name already exists in this scope"
    find_name.assert_awaited_once_with(session, server_id, category_id, "announcements")
    update.assert_not_awaited()


async def test_rejects_member_without_manage_channels() -> None:
    session = AsyncMock()
    user_id, server_id = uuid4(), uuid4()

    with (
        _manager(
            server_id,
            HTTPException(status_code=403, detail="Missing required permission"),
        ),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(False, {"view_channels"}),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id", new_callable=AsyncMock
        ) as find_channel,
        pytest.raises(HTTPException) as error,
    ):
        await update_channel(
            session,
            user_id,
            server_id,
            uuid4(),
            UpdateChannelRequest(topic="Private", version=1),
        )

    assert error.value.status_code == 403
    assert error.value.detail == "Missing required permission"
    find_channel.assert_not_awaited()


@pytest.mark.parametrize("server_exists", [False, True])
async def test_hides_missing_server_and_missing_or_cross_server_channel(
    server_exists: bool,
) -> None:
    session = AsyncMock()
    user_id, server_id = uuid4(), uuid4()

    with (
        _manager(
            server_id,
            None if server_exists else HTTPException(status_code=404, detail="Server not found"),
        ),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id) if server_exists else None,
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(True, set()),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=None,
        ),
        pytest.raises(HTTPException) as error,
    ):
        await update_channel(
            session,
            user_id,
            server_id,
            uuid4(),
            UpdateChannelRequest(topic="Updated", version=1),
        )

    assert error.value.status_code == 404
    assert error.value.detail == ("Channel not found" if server_exists else "Server not found")


async def test_rejects_stale_version_without_overwriting() -> None:
    session = AsyncMock()
    user_id, server_id, channel_id = uuid4(), uuid4(), uuid4()

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(False, {"administrator"}),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=_channel(server_id, channel_id=channel_id, version=2),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "app.modules.community.repository.update_channel",
            new_callable=AsyncMock,
            return_value=None,
        ),
        pytest.raises(HTTPException) as error,
    ):
        await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest(topic="Stale write", version=1),
        )

    assert error.value.status_code == 409
    assert error.value.detail == "Channel version conflict"
    session.rollback.assert_awaited_once()
    session.commit.assert_not_awaited()


async def test_translates_concurrent_duplicate_name_constraint() -> None:
    session = AsyncMock()
    user_id, server_id, channel_id = uuid4(), uuid4(), uuid4()

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(True, set()),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=_channel(server_id, channel_id=channel_id),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "app.modules.community.repository.update_channel",
            new_callable=AsyncMock,
            side_effect=IntegrityError("UPDATE channels", {}, Exception("unique")),
        ),
        pytest.raises(HTTPException) as error,
    ):
        await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest(name="announcements", version=1),
        )

    assert error.value.status_code == 409
    assert error.value.detail == "Channel name already exists in this scope"
    session.rollback.assert_awaited_once()


async def test_concurrent_move_constraint_conflict_rolls_back_without_commit() -> None:
    session = AsyncMock()
    user_id, server_id, channel_id = uuid4(), uuid4(), uuid4()
    destination_category_id = uuid4()

    with (
        _manager(server_id),
        patch(
            "app.modules.community.repository.lock_server_for_member",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=server_id),
        ),
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(True, set()),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_id",
            new_callable=AsyncMock,
            return_value=_channel(server_id, channel_id=channel_id),
        ),
        patch(
            "app.modules.community.repository.find_category_by_id",
            new_callable=AsyncMock,
            return_value=SimpleNamespace(id=destination_category_id),
        ),
        patch(
            "app.modules.community.repository.find_channel_by_name",
            new_callable=AsyncMock,
            return_value=None,
        ),
        patch(
            "app.modules.community.repository.update_channel",
            new_callable=AsyncMock,
            side_effect=IntegrityError("UPDATE channels", {}, Exception("constraint")),
        ),
        pytest.raises(HTTPException) as error,
    ):
        await update_channel(
            session,
            user_id,
            server_id,
            channel_id,
            UpdateChannelRequest(category_id=destination_category_id, version=1),
        )

    assert error.value.status_code == 409
    session.rollback.assert_awaited_once()
    session.commit.assert_not_awaited()
