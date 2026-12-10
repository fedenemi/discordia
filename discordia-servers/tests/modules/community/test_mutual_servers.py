"""DIS-24: common-community reads use the authenticated viewer and bounded pages."""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.community.mutual_servers import (
    ListMutualServers,
    MutualServer,
    MutualServerPage,
    MutualServersRequestError,
    MutualServersUnavailableError,
)


async def test_current_pair_and_cursor_are_delegated_without_account_or_role_enumeration():
    viewer, target, cursor = uuid4(), uuid4(), uuid4()
    page = MutualServerPage((MutualServer(uuid4(), "Shared", None),), None)
    repository = AsyncMock()
    repository.page.return_value = page
    assert await ListMutualServers(repository).get(viewer, target, 25, cursor) == page
    repository.page.assert_awaited_once_with(viewer, target, 25, cursor)


@pytest.mark.parametrize("limit", [0, 51])
async def test_non_http_callers_cannot_bypass_page_bounds(limit):
    repository = AsyncMock()
    with pytest.raises(MutualServersRequestError):
        await ListMutualServers(repository).get(uuid4(), uuid4(), limit, None)
    repository.page.assert_not_awaited()


async def test_unavailable_projection_is_not_an_empty_intersection():
    repository = AsyncMock()
    repository.page.side_effect = MutualServersUnavailableError()
    with pytest.raises(MutualServersUnavailableError):
        await ListMutualServers(repository).get(uuid4(), uuid4(), 25, None)
