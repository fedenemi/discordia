"""Assignment service privacy and fence ordering (CA3).

Use existing adapters for early denials, without prescribing new persistence
helpers. Successful policy cases and target ceilings use real committed sessions
in test_member_role_assignments, where split role unions are observable.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community import roles


@pytest.mark.parametrize("operation", ["assign_role", "remove_role"])
@pytest.mark.parametrize("reason", ["inactive", "nonmember", "ordinary", "channel_manager"])
async def test_current_membership_and_authority_precede_targets_and_noop(operation, reason):
    actor, server_id, membership_id, role_id = (uuid4() for _ in range(4))
    server = SimpleNamespace(id=server_id, access_version=7, default_role_id=uuid4())
    session = AsyncMock()
    observed = []

    async def fence(*args):
        observed.append("server")
        return None if reason == "inactive" else server

    async def member(*args):
        assert observed == ["server"]
        observed.append("membership")
        return None if reason == "nonmember" else server

    async def grants(*args):
        assert observed == ["server", "membership"]
        observed.append("authority")
        return False, {"manage_channels"} if reason == "channel_manager" else set()

    with (
        patch("app.modules.community.role_repository.lock_server", side_effect=fence),
        patch("app.modules.community.repository.find_server_for_member", side_effect=member),
        patch("app.modules.community.repository.get_effective_permissions", side_effect=grants),
        pytest.raises(HTTPException) as error,
    ):
        await getattr(roles, operation)(session, actor, server_id, membership_id, role_id)
    status = 404 if reason in {"inactive", "nonmember"} else 403
    assert error.value.status_code == status
    assert error.value.detail == (
        "Server not found" if status == 404 else "Missing required permission"
    )
    assert (
        observed
        == {
            "inactive": ["server"],
            "nonmember": ["server", "membership"],
            "ordinary": ["server", "membership", "authority"],
            "channel_manager": ["server", "membership", "authority"],
        }[reason]
    )
    # The two target UUIDs may be absent or foreign: no adapter target query is legal yet.
    for adapter in (session.execute, session.scalar):
        for call in adapter.await_args_list:
            values = call.args[0].compile().params.values()
            assert membership_id not in values and role_id not in values
    for call in session.get.await_args_list:
        assert call.args[1] not in {membership_id, role_id}
    session.commit.assert_not_awaited()
    session.flush.assert_not_awaited()
    session.add.assert_not_called()
    session.delete.assert_not_awaited()


@pytest.mark.parametrize("operation", ["assign_role", "remove_role"])
async def test_unexpected_fence_failure_retains_cause_and_never_commits(operation):
    session = AsyncMock()
    failure = RuntimeError("test-only database failure")
    with (
        patch("app.modules.community.role_repository.lock_server", side_effect=failure),
        patch(
            "app.modules.community.repository.find_server_for_member", new_callable=AsyncMock
        ) as member,
        pytest.raises(RuntimeError) as error,
    ):
        await getattr(roles, operation)(session, uuid4(), uuid4(), uuid4(), uuid4())
    assert error.value is failure
    member.assert_not_awaited()
    session.commit.assert_not_awaited()
