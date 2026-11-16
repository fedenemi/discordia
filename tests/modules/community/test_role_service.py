"""Role creation authority at the application boundary, without SQL query assertions.

Mocks replace the concrete persistence calls, never introduce a production port.
Real split-grant union, commits and lock ordering are exercised by integration tests.
"""

from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.modules.community.roles import create_role, list_roles
from app.modules.community.schemas import CreateRoleRequest

BASELINE = {"connect_voice", "create_invites", "send_messages", "speak", "view_channels"}


def creation_boundary(server_id, *, is_owner=False, permissions=(), member=True, active=True):
    """Use the existing membership/grant adapters and the necessary server fence seam."""
    stack = ExitStack()
    server = SimpleNamespace(id=server_id, default_role_id=uuid4(), access_version=1, live_seq=1)
    stack.enter_context(
        patch(
            "app.modules.community.roles.role_repository.lock_server",
            new_callable=AsyncMock,
            return_value=server if active else None,
        )
    )
    stack.enter_context(
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=server if member and active else None,
        )
    )
    stack.enter_context(
        patch(
            "app.modules.community.repository.get_effective_permissions",
            new_callable=AsyncMock,
            return_value=(is_owner, set(permissions)),
        )
    )
    created = SimpleNamespace(
        id=uuid4(), server_id=server_id, name="Study", hierarchy_position=21, version=1
    )
    insert = stack.enter_context(
        patch(
            "app.modules.community.roles.role_repository.insert_role",
            new_callable=AsyncMock,
            return_value=created,
        )
    )
    return stack, insert


@pytest.mark.parametrize(
    ("owner", "permissions"),
    [(True, set()), (False, {"administrator"}), (False, BASELINE | {"manage_roles"})],
)
async def test_owner_admin_and_complete_limited_manager_create(owner, permissions):
    server_id, actor = uuid4(), uuid4()
    session = AsyncMock()
    session.add = Mock()
    boundary, insert = creation_boundary(server_id, is_owner=owner, permissions=permissions)
    with boundary:
        response = await create_role(session, actor, server_id, CreateRoleRequest(name="Study"))
    assert response.server_id == server_id and response.name == "Study"
    assert response.permissions == sorted(BASELINE)
    assert response.version == 1 and response.is_default is False
    insert.assert_awaited_once()
    session.commit.assert_awaited_once()
    live = session.add.call_args.args[0].payload
    assert live["event"] == "server.role.created" and live["seq"] == "2"
    assert live["audience"] == {"kind": "server_members"}
    assert live["data"] == {"role": response.model_dump(mode="json")}


@pytest.mark.parametrize(
    "permissions",
    [set(), BASELINE, {"manage_channels"}, {"manage_roles"}]
    + [(BASELINE - {missing}) | {"manage_roles"} for missing in sorted(BASELINE)],
)
async def test_management_and_every_initial_grant_are_required(permissions):
    server_id = uuid4()
    session = AsyncMock()
    boundary, insert = creation_boundary(server_id, permissions=permissions)
    with boundary, pytest.raises(HTTPException) as error:
        await create_role(session, uuid4(), server_id, CreateRoleRequest(name="Study"))
    assert error.value.status_code == 403
    assert error.value.detail == "Missing required permission"
    insert.assert_not_awaited()
    session.commit.assert_not_awaited()


@pytest.mark.parametrize(("member", "active"), [(False, True), (True, False)])
async def test_creation_requires_current_membership_and_active_server(member, active):
    server_id = uuid4()
    session = AsyncMock()
    boundary, insert = creation_boundary(
        server_id, is_owner=True, permissions={"administrator"}, member=member, active=active
    )
    with boundary, pytest.raises(HTTPException) as error:
        await create_role(session, uuid4(), server_id, CreateRoleRequest(name="Study"))
    assert error.value.status_code == 404 and error.value.detail == "Server not found"
    insert.assert_not_awaited()
    session.commit.assert_not_awaited()


async def test_catalog_authorizes_membership_before_inspecting_cursor():
    session = AsyncMock()
    with (
        patch(
            "app.modules.community.repository.find_server_for_member",
            new_callable=AsyncMock,
            return_value=None,
        ),
        pytest.raises(HTTPException) as error,
    ):
        await list_roles(session, uuid4(), uuid4(), 1, uuid4())
    assert error.value.status_code == 404 and error.value.detail == "Server not found"


async def test_unexpected_persistence_failure_retains_its_cause():
    server_id = uuid4()
    session = AsyncMock()
    failure = RuntimeError("test-only persistence failure")
    boundary, insert = creation_boundary(server_id, is_owner=True)
    insert.side_effect = failure
    with boundary, pytest.raises(RuntimeError) as error:
        await create_role(session, uuid4(), server_id, CreateRoleRequest(name="Study"))
    assert error.value is failure
    session.commit.assert_not_awaited()
