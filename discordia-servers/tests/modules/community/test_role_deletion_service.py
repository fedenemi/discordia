"""Deletion authorizes from current state before revealing or removing a target.

Existing repository/session boundaries supply controlled reads. Integration tests
own SQL cleanup and real concurrency; these cases keep policy ordering visible.
"""

from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import channel_permission_repository, repository, role_repository
from app.modules.community.models import CommunityOutbox
from app.modules.community.roles import delete_role
from app.modules.community.schemas import DeleteRoleRequest


@pytest.fixture
def boundary(monkeypatch):
    actor, server_id, target = uuid4(), uuid4(), uuid4()
    server = SimpleNamespace(id=server_id, default_role_id=uuid4(), access_version=11, live_seq=1)
    role = SimpleNamespace(
        id=target, server_id=server_id, name="Owner Admin", hierarchy_position=999, version=7
    )
    state = SimpleNamespace(
        actor=actor,
        server=server,
        role=role,
        active=True,
        member=True,
        owner=False,
        permissions={"manage_roles", "view_channels", "speak"},
        grants=["speak", "view_channels"],
        present=True,
        order=[],
        added=[],
    )
    session = AsyncMock(spec=AsyncSession)
    session.add = Mock(side_effect=state.added.append)
    session.add_all = Mock(side_effect=state.added.extend)
    state.session = session

    async def lock(*args):
        state.order.append("lock")
        return server if state.active else None

    async def member(*args):
        state.order.append("member")
        return server if state.member else None

    async def authority(*args):
        state.order.append("authority")
        return state.owner, state.permissions

    async def execute(statement, *args, **kwargs):
        state.order.append("read" if statement.is_select else "write")
        result = Mock()
        result.scalar_one_or_none.return_value = role if state.present else None
        result.scalars.return_value.all.return_value = []
        result.all.return_value = []
        return result

    async def grants(*args):
        state.order.append("grants")
        return state.grants

    async def commit():
        state.order.append("commit")

    monkeypatch.setattr(role_repository, "lock_server", lock)
    monkeypatch.setattr(repository, "find_server_for_member", member)
    monkeypatch.setattr(repository, "get_effective_permissions", authority)
    monkeypatch.setattr(role_repository, "read_role_permissions", grants)
    monkeypatch.setattr(
        channel_permission_repository, "has_undelegable_rules", AsyncMock(return_value=False)
    )
    session.execute.side_effect = execute
    session.commit.side_effect = commit
    return state


async def command(b, version=7):
    return await delete_role(
        b.session, b.actor, b.server.id, b.role.id, DeleteRoleRequest(version=version)
    )


def assert_rejected(b):
    assert "write" not in b.order and not b.added
    b.session.commit.assert_not_awaited()
    b.session.flush.assert_not_awaited()
    assert b.server.access_version == 11


@pytest.mark.parametrize(
    "change,status,detail,order",
    [
        ("active", 404, "Server not found", ["lock"]),
        ("member", 404, "Server not found", ["lock", "member"]),
        ("permissions", 403, "Missing required permission", ["lock", "member", "authority"]),
    ],
)
@pytest.mark.parametrize("present", [False, True])
async def test_membership_authority_and_active_fence_precede_target(
    boundary, change, status, detail, order, present
):
    b = boundary
    setattr(b, change, set() if change == "permissions" else False)
    b.present = present
    with pytest.raises(HTTPException) as error:
        await command(b)
    assert (error.value.status_code, error.value.detail) == (status, detail)
    assert b.order == order
    assert_rejected(b)


@pytest.mark.parametrize(
    "owner,permissions,grants",
    [
        (True, set(), ["administrator"]),
        (False, {"administrator"}, ["manage_roles", "manage_messages"]),
        (False, {"manage_roles", "view_channels", "speak"}, ["speak", "view_channels"]),
        (False, {"manage_roles"}, []),
        (False, {"administrator"}, ["administrator"]),
        (False, {"manage_roles"}, ["manage_roles"]),
    ],
)
async def test_owner_admin_union_empty_and_self_held_roles_can_commit(
    boundary, owner, permissions, grants
):
    b = boundary
    b.owner, b.permissions, b.grants = owner, permissions, grants
    result = await command(b)
    assert result is None
    assert b.order[:3] == ["lock", "member", "authority"]
    assert b.order.index("grants") < b.order.index("write") < b.order.index("commit")
    assert b.order[-1] == "commit"
    b.session.commit.assert_awaited_once()
    assert b.server.access_version == 12
    rows = [row for row in b.added if isinstance(row, CommunityOutbox)]
    events = [row for row in rows if row.event_type != "servers.live_dispatch.v1"]
    live = [row.payload for row in rows if row.event_type == "servers.live_dispatch.v1"]
    assert [item["event"] for item in live] == ["server.role.deleted"]
    assert live[0]["data"] == {"role_id": str(b.role.id), "access_version": "12"}
    assert len(events) == 1
    assert events[0].event_type == "servers.permissions_changed.v1"
    assert events[0].payload["actor_id"] == str(b.actor)


@pytest.mark.parametrize(
    "permissions,grants",
    [
        ({"manage_roles", "view_channels"}, ["view_channels", "administrator"]),
        ({"manage_roles"}, ["speak"]),
        ({"manage_channels"}, []),
        (set(), []),
    ],
)
async def test_management_and_actual_target_grant_ceiling_are_required(
    boundary, permissions, grants
):
    b = boundary
    b.permissions, b.grants = permissions, grants
    with pytest.raises(HTTPException) as error:
        await command(b)
    assert (error.value.status_code, error.value.detail) == (403, "Missing required permission")
    assert_rejected(b)


@pytest.mark.parametrize("name,position", [("Owner", 0), ("Admin", 999), ("Manager", 1)])
async def test_names_positions_and_staff_metadata_are_not_authority(boundary, name, position):
    b = boundary
    b.role.name, b.role.hierarchy_position = name, position
    b.permissions = set()
    b.server.is_staff = True
    with pytest.raises(HTTPException) as error:
        await command(b)
    assert (error.value.status_code, error.value.detail) == (403, "Missing required permission")
    assert b.order == ["lock", "member", "authority"]
    assert_rejected(b)


async def test_authorized_absent_or_foreign_target_uses_scoped_role_404(boundary):
    b = boundary
    b.present = False
    with pytest.raises(HTTPException) as error:
        await command(b)
    assert (error.value.status_code, error.value.detail) == (404, "Role not found")
    assert b.order[:3] == ["lock", "member", "authority"]
    assert "grants" not in b.order
    statement = b.session.execute.await_args.args[0]
    assert b.server.id in statement.compile().params.values()
    assert b.role.id in statement.compile().params.values()
    assert_rejected(b)


@pytest.mark.parametrize(
    "owner,permissions",
    [
        (True, set()),
        (False, {"administrator"}),
        (False, {"manage_roles", "view_channels", "speak"}),
    ],
)
@pytest.mark.parametrize("version", [7, 6])
async def test_current_default_is_protected_before_revision_for_every_authority(
    boundary, owner, permissions, version
):
    b = boundary
    b.owner, b.permissions = owner, permissions
    b.server.default_role_id = b.role.id
    with pytest.raises(HTTPException) as error:
        await command(b, version)
    assert (error.value.status_code, error.value.detail) == (409, "Default role cannot be deleted")
    assert "grants" in b.order
    assert_rejected(b)


async def test_ceiling_precedes_default_and_revision_disclosure(boundary):
    b = boundary
    b.grants = ["administrator"]
    b.server.default_role_id = b.role.id
    with pytest.raises(HTTPException) as error:
        await command(b, 6)
    assert (error.value.status_code, error.value.detail) == (403, "Missing required permission")
    assert_rejected(b)


async def test_stale_revision_cannot_write(boundary):
    with pytest.raises(HTTPException) as error:
        await command(boundary, 6)
    assert (error.value.status_code, error.value.detail) == (409, "Role version conflict")
    assert_rejected(boundary)


async def test_commit_failure_is_preserved_and_cannot_report_success(boundary):
    failure = RuntimeError("test-only commit failure")
    boundary.session.commit.side_effect = failure
    with pytest.raises(RuntimeError) as error:
        await command(boundary)
    assert error.value is failure
    boundary.session.commit.assert_awaited_once()
