"""Actor checks precede protected cursor/target resolution without write fences."""

import importlib
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import HTTPException


@pytest.mark.parametrize("operation", ["list_role_management_members", "read_member_roles"])
@pytest.mark.parametrize("reason", ["nonmember", "ordinary", "channel_manager"])
async def test_actor_first_even_with_invalid_cursor_and_absent_target(operation, reason):
    reads = importlib.import_module("app.modules.community.member_reads")
    actor, server_id, target = uuid4(), uuid4(), uuid4()
    session = AsyncMock()
    observed = []

    async def member(*args):
        observed.append("membership")
        return None if reason == "nonmember" else SimpleNamespace(id=server_id, access_version=1)

    async def authority(*args):
        assert observed == ["membership"]
        observed.append("authority")
        return False, {"manage_channels"} if reason == "channel_manager" else set()

    with (
        patch("app.modules.community.repository.find_server_for_member", side_effect=member),
        patch("app.modules.community.repository.get_effective_permissions", side_effect=authority),
        patch("app.modules.community.role_repository.lock_server", new_callable=AsyncMock) as fence,
        pytest.raises(HTTPException) as failure,
    ):
        ids = (server_id,) if operation == "list_role_management_members" else (server_id, target)
        await getattr(reads, operation)(session, actor, *ids, cursor="invalid")
    assert failure.value.status_code == (404 if reason == "nonmember" else 403)
    assert failure.value.detail == (
        "Server not found" if reason == "nonmember" else "Missing required permission"
    )
    assert observed == (["membership"] if reason == "nonmember" else ["membership", "authority"])
    fence.assert_not_awaited()
    for call in session.execute.await_args_list:
        statement = call.args[0]
        if hasattr(statement, "compile"):
            assert target not in statement.compile().params.values()
    session.commit.assert_not_awaited()
    session.flush.assert_not_awaited()
    session.add.assert_not_called()
    session.delete.assert_not_awaited()
