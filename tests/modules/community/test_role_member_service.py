"""Enumeration checks current actor authority before discovering role or cursor data."""

from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from app.modules.community import roles


def adapters(
    session, server, *, member=True, owner=False, grants=(), target=True, anchor=True, rows=()
):
    """Control existing adapter seams; no production test indirection is required."""
    calls = []
    mocks = {}
    results = {
        "repository.find_server_for_member": server if member else None,
        "repository.get_effective_permissions": (owner, set(grants)),
        "role_repository.find_role": SimpleNamespace(id=uuid4()) if target else None,
        "role_repository.find_role_member_cursor": uuid4() if anchor else None,
        "role_repository.read_role_member_page": list(rows),
    }
    stack = ExitStack()
    for symbol, value in results.items():

        async def result(*args, symbol=symbol, value=value):
            calls.append(symbol.rsplit(".", 1)[-1])
            if symbol == "role_repository.find_role" and value is not None:
                return SimpleNamespace(id=args[2])
            if symbol == "role_repository.find_role_member_cursor" and value is not None:
                return args[3]
            return value

        mock = AsyncMock(side_effect=result)
        stack.enter_context(patch("app.modules.community." + symbol, mock, create=True))
        mocks[symbol.rsplit(".", 1)[-1]] = mock
    for method in ("execute", "scalar", "get", "flush", "commit"):
        getattr(session, method).side_effect = AssertionError("Unexpected persistence or mutation")
    return stack, calls, mocks


@pytest.mark.parametrize(
    "member,owner,grants,status,detail",
    [
        (False, True, (), 404, "Server not found"),
        (False, False, ("administrator",), 404, "Server not found"),
        (True, False, (), 403, "Missing required permission"),
        (True, False, ("manage_channels",), 403, "Missing required permission"),
    ],
)
async def test_authority_precedes_target_and_cursor(member, owner, grants, status, detail):
    session, server_id, actor, role_id, cursor = AsyncMock(), uuid4(), uuid4(), uuid4(), uuid4()
    stack, calls, mocks = adapters(
        session, SimpleNamespace(id=server_id), member=member, owner=owner, grants=grants
    )
    with stack, pytest.raises(HTTPException) as error:
        await roles.list_role_members(session, actor, server_id, role_id, 1, cursor)
    assert (error.value.status_code, error.value.detail) == (status, detail)
    assert calls == (
        ["find_server_for_member", "get_effective_permissions"]
        if member
        else ["find_server_for_member"]
    )
    mocks["find_role"].assert_not_awaited()
    mocks["find_role_member_cursor"].assert_not_awaited()
    mocks["read_role_member_page"].assert_not_awaited()


@pytest.mark.parametrize(
    "owner,grants", [(True, ()), (False, ("administrator",)), (False, ("manage_roles",))]
)
async def test_manager_read_has_no_mutation_grant_ceiling_or_lock(owner, grants):
    session, server_id, actor, role_id = AsyncMock(), uuid4(), uuid4(), uuid4()
    rows = [(UUID(int=1), uuid4()), (UUID(int=2), uuid4())]
    stack, calls, mocks = adapters(
        session, SimpleNamespace(id=server_id), owner=owner, grants=grants, rows=rows
    )
    with (
        stack,
        patch.object(
            roles,
            "_require_role_grant_ceiling",
            side_effect=AssertionError("Enumeration applied mutation ceiling"),
        ),
    ):
        page = await roles.list_role_members(session, actor, server_id, role_id, 1)
    assert page.model_dump(mode="json") == {
        "members": [{"membership_id": str(rows[0][0]), "user_id": str(rows[0][1])}],
        "next_cursor": str(rows[0][0]),
    }
    assert calls == [
        "find_server_for_member",
        "get_effective_permissions",
        "find_role",
        "read_role_member_page",
    ]
    mocks["find_role"].assert_awaited_once_with(session, server_id, role_id)
    mocks["read_role_member_page"].assert_awaited_once_with(session, server_id, role_id, 1, None)
    session.commit.assert_not_awaited()
    session.flush.assert_not_awaited()


@pytest.mark.parametrize(
    "target,anchor,status,detail",
    [
        (False, False, 404, "Role not found"),
        (True, False, 422, "Invalid role member list cursor"),
    ],
)
async def test_scoped_role_precedes_cursor_and_page(target, anchor, status, detail):
    session, server_id, actor, role_id, cursor = AsyncMock(), uuid4(), uuid4(), uuid4(), uuid4()
    stack, calls, mocks = adapters(
        session, SimpleNamespace(id=server_id), owner=True, target=target, anchor=anchor
    )
    with stack, pytest.raises(HTTPException) as error:
        await roles.list_role_members(session, actor, server_id, role_id, 1, cursor)
    assert (error.value.status_code, error.value.detail) == (status, detail)
    expected = ["find_server_for_member", "get_effective_permissions", "find_role"]
    assert calls == expected + (["find_role_member_cursor"] if target else [])
    if target:
        mocks["find_role_member_cursor"].assert_awaited_once_with(
            session, server_id, role_id, cursor
        )
    mocks["read_role_member_page"].assert_not_awaited()


@pytest.mark.parametrize("size", [0, 1, 2])
async def test_final_pages_have_no_cursor_and_return_only_identifiers(size):
    session, server_id, actor, role_id, cursor = AsyncMock(), uuid4(), uuid4(), uuid4(), uuid4()
    rows = [(UUID(int=i + 1), uuid4()) for i in range(size)]
    stack, calls, mocks = adapters(session, SimpleNamespace(id=server_id), owner=True, rows=rows)
    with stack:
        page = await roles.list_role_members(session, actor, server_id, role_id, 2, cursor)
    assert page.next_cursor is None
    assert [(item.membership_id, item.user_id) for item in page.members] == rows
    assert calls[-2:] == ["find_role_member_cursor", "read_role_member_page"]
    mocks["read_role_member_page"].assert_awaited_once_with(session, server_id, role_id, 2, cursor)
