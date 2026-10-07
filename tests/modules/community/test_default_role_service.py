"""Selection hides targets until current membership and mutation authority pass.

Existing adapters control the authorization boundary. Successful grant unions,
pointer writes and no-op behavior are asserted against PostgreSQL separately.
"""

from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.roles import _role_response, select_default_role
from app.modules.community.schemas import SelectDefaultRoleRequest


@pytest.mark.parametrize(
    ("active", "member", "permissions", "status", "detail"),
    [
        (False, True, {"administrator"}, 404, "Server not found"),
        (True, False, {"administrator"}, 404, "Server not found"),
        (True, True, set(), 403, "Missing required permission"),
        (True, True, {"manage_channels"}, 403, "Missing required permission"),
        (True, True, {"view_channels"}, 403, "Missing required permission"),
    ],
)
@pytest.mark.parametrize("current_target", [False, True])
async def test_server_member_and_authority_precede_target_even_for_replay(
    active, member, permissions, status, detail, current_target
):
    server_id, actor, target = uuid4(), uuid4(), uuid4()
    server = SimpleNamespace(id=server_id, default_role_id=target if current_target else uuid4())
    original_default = server.default_role_id
    session = AsyncMock()
    session.execute.side_effect = AssertionError("Target persistence touched before authority")
    session.scalar.side_effect = AssertionError("Target persistence touched before authority")
    session.get.side_effect = AssertionError("Target persistence touched before authority")
    order = []

    async def lock(*args):
        order.append("lock")
        return server if active else None

    async def membership(*args):
        order.append("member")
        return server if member else None

    async def grants(*args):
        order.append("authority")
        return False, permissions

    with ExitStack() as stack:
        stack.enter_context(patch("app.modules.community.role_repository.lock_server", lock))
        stack.enter_context(
            patch("app.modules.community.repository.find_server_for_member", membership)
        )
        stack.enter_context(
            patch("app.modules.community.repository.get_effective_permissions", grants)
        )
        with pytest.raises(HTTPException) as error:
            await select_default_role(
                session, actor, server_id, SelectDefaultRoleRequest(role_id=target)
            )
    assert error.value.status_code == status and error.value.detail == detail
    expected_order = ["lock"]
    if active:
        expected_order.append("member")
        if member:
            expected_order.append("authority")
    assert order == expected_order
    assert server.default_role_id == original_default
    session.commit.assert_not_awaited()


def test_shared_projection_keeps_exact_fields_and_sorts_unique_explicit_grants():
    role = SimpleNamespace(
        id=uuid4(), server_id=uuid4(), name="Admin", hierarchy_position=99, version=8
    )
    response = _role_response(role, ["speak", "view_channels", "speak"], role.id)
    assert response.model_dump(mode="json") == {
        "id": str(role.id),
        "server_id": str(role.server_id),
        "name": "Admin",
        "permissions": ["speak", "view_channels"],
        "hierarchy_position": 99,
        "version": 8,
        "is_default": True,
    }
