"""The outbox trigger signals committed inserts only, on real PostgreSQL."""

import asyncio

import asyncpg
import pytest

from app.db.outbox_wake import COMMUNITY_OUTBOX_CHANNEL

pytestmark = pytest.mark.integration


def identity(actor):
    return {"X-Discordia-User-Id": str(actor), "X-Discordia-Is-Staff": "false"}


async def test_role_creation_is_heard_after_commit_and_a_refused_one_is_silent(
    assignment_client, role_community, integration_database
):
    c = role_community
    database = integration_database.runtime.database
    listener = await asyncpg.connect(
        host=database.host,
        port=database.port,
        database=database.name,
        user=database.user,
        password=database.password.get_secret_value(),
    )
    heard: asyncio.Queue[str] = asyncio.Queue()
    try:
        await listener.add_listener(
            COMMUNITY_OUTBOX_CHANNEL, lambda *notification: heard.put_nowait(notification[2])
        )
        refused = await assignment_client.post(
            f"/api/v1/servers/{c.server_id}/roles", json={"name": "No"}, headers=identity(c.member)
        )
        assert refused.status_code == 403
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(heard.get(), timeout=0.5)
        created = await assignment_client.post(
            f"/api/v1/servers/{c.server_id}/roles", json={"name": "Yes"}, headers=identity(c.owner)
        )
        assert created.status_code == 201
        assert await asyncio.wait_for(heard.get(), timeout=5) == COMMUNITY_OUTBOX_CHANNEL
        assert heard.empty()
    finally:
        await listener.close()
