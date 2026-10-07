"""The edit fence precedes current membership and authority, even for no-op commands.

Only existing early persistence boundaries are mocked. Target policy, committed
state, self-demotion and grant ceilings are covered with real PostgreSQL below.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.roles import replace_role_permissions
from app.modules.community.schemas import ReplaceRolePermissionsRequest


@pytest.mark.parametrize("state", ["missing", "nonmember", "unauthorized"])
async def test_server_fence_and_current_authority_precede_target_resolution(state):
    server_id, actor = uuid4(), uuid4()
    server = SimpleNamespace(id=server_id, default_role_id=uuid4())
    session = AsyncMock()
    order = []

    async def lock(*_):
        order.append("lock")
        return None if state == "missing" else server

    async def member(*_):
        order.append("member")
        return None if state == "nonmember" else server

    async def authority(*_):
        order.append("authority")
        return False, set()

    with (
        patch("app.modules.community.role_repository.lock_server", side_effect=lock),
        patch("app.modules.community.repository.find_server_for_member", side_effect=member),
        patch("app.modules.community.repository.get_effective_permissions", side_effect=authority),
        pytest.raises(HTTPException) as error,
    ):
        await replace_role_permissions(
            session,
            actor,
            server_id,
            uuid4(),
            ReplaceRolePermissionsRequest(permissions=[], version=1),
        )
    assert (
        order
        == {
            "missing": ["lock"],
            "nonmember": ["lock", "member"],
            "unauthorized": ["lock", "member", "authority"],
        }[state]
    )
    assert error.value.status_code == (403 if state == "unauthorized" else 404)
    assert error.value.detail == (
        "Missing required permission" if state == "unauthorized" else "Server not found"
    )
    session.commit.assert_not_awaited()
    session.add.assert_not_called()
