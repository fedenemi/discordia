"""The outbox trigger signals committed inserts only, on real PostgreSQL."""

import asyncio
from uuid import uuid4

import asyncpg
import pytest
from sqlalchemy import delete, insert

from app.db.outbox_wake import IDENTITY_OUTBOX_CHANNEL
from app.modules.identity.models import IdentityOutbox
from tests.integration.test_profile_postgres import (
    _cleanup_user_and_profile,
    _seed_user_and_profile,
)


def _row(event_id, user_id):
    return {
        "id": event_id,
        "user_id": user_id,
        "event_type": "users.session_revoked.v1",
        "payload": {},
    }


@pytest.mark.integration
async def test_listener_hears_a_committed_insert_and_nothing_for_a_rollback(
    runtime_engine, integration_database
):
    database = integration_database.runtime.database
    listener = await asyncpg.connect(
        host=database.host,
        port=database.port,
        database=database.name,
        user=database.user,
        password=database.password.get_secret_value(),
    )
    heard: asyncio.Queue[str] = asyncio.Queue()
    committed, user_id = uuid4(), uuid4()
    await _seed_user_and_profile(runtime_engine, user_id)
    try:
        await listener.add_listener(
            IDENTITY_OUTBOX_CHANNEL, lambda *notification: heard.put_nowait(notification[2])
        )
        async with runtime_engine.connect() as connection:
            transaction = await connection.begin()
            await connection.execute(insert(IdentityOutbox).values(**_row(uuid4(), user_id)))
            await transaction.rollback()
        with pytest.raises(TimeoutError):
            await asyncio.wait_for(heard.get(), timeout=0.5)
        async with runtime_engine.begin() as connection:
            await connection.execute(insert(IdentityOutbox).values(**_row(committed, user_id)))
            # The signal is held until commit, so nothing is heard mid-transaction.
            with pytest.raises(TimeoutError):
                await asyncio.wait_for(heard.get(), timeout=0.3)
        assert await asyncio.wait_for(heard.get(), timeout=5) == IDENTITY_OUTBOX_CHANNEL
        assert heard.empty()
    finally:
        await listener.close()
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(IdentityOutbox).where(IdentityOutbox.id == committed))
        await _cleanup_user_and_profile(runtime_engine, user_id)
