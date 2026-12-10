"""Exercise durable and concurrent user-block behavior against migrated PostgreSQL."""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.core.factory import create_app
from app.modules.identity.blocks.repository import SqlAlchemyUserBlockRepository
from app.modules.identity.blocks.schemas import ContactDecisionRequest, UserBlockListQuery
from app.modules.identity.blocks.service import decide_private_contact, list_user_blocks
from app.modules.identity.models import IdentityOutbox, User, UserBlock

if TYPE_CHECKING:
    from tests.conftest import IntegrationDatabase


async def _create_users(engine: AsyncEngine, count: int) -> list[UUID]:
    user_ids = [uuid4() for _ in range(count)]
    async with engine.begin() as connection:
        await connection.execute(
            insert(User),
            [
                {
                    "id": user_id,
                    "email": f"{user_id}@example.test",
                    "password_hash": "encoded-password-hash",
                }
                for user_id in user_ids
            ],
        )
    return user_ids


async def _delete_users(engine: AsyncEngine, user_ids: list[UUID]) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            delete(UserBlock).where(
                (UserBlock.blocker_user_id.in_(user_ids))
                | (UserBlock.blocked_user_id.in_(user_ids))
            )
        )
        # Block changes leave a live cue that references the blocker.
        await connection.execute(delete(IdentityOutbox).where(IdentityOutbox.user_id.in_(user_ids)))
        await connection.execute(delete(User).where(User.id.in_(user_ids)))


@pytest.mark.integration
async def test_concurrent_blocks_persist_once_and_enforce_recipient_direction(
    runtime_engine: AsyncEngine,
) -> None:
    blocker_user_id, blocked_user_id = await _create_users(runtime_engine, 2)
    session_factory = async_sessionmaker(runtime_engine, expire_on_commit=False)

    async def add_block() -> bool:
        async with session_factory() as session:
            return await SqlAlchemyUserBlockRepository(session).add_block(
                blocker_user_id, blocked_user_id
            )

    try:
        assert await asyncio.gather(add_block(), add_block()) == [True, True]

        async with session_factory() as session:
            repository = SqlAlchemyUserBlockRepository(session)
            assert await repository.contains(blocker_user_id, blocked_user_id) is True
            denied = await decide_private_contact(
                repository,
                ContactDecisionRequest(
                    initiator_user_id=blocked_user_id,
                    recipient_user_id=blocker_user_id,
                ),
            )
            reverse = await decide_private_contact(
                repository,
                ContactDecisionRequest(
                    initiator_user_id=blocker_user_id,
                    recipient_user_id=blocked_user_id,
                ),
            )
            assert denied.allowed is False
            assert reverse.allowed is True

        async with runtime_engine.connect() as connection:
            count = await connection.scalar(
                select(func.count())
                .select_from(UserBlock)
                .where(
                    UserBlock.blocker_user_id == blocker_user_id,
                    UserBlock.blocked_user_id == blocked_user_id,
                )
            )
            assert count == 1

        async with session_factory() as session:
            await SqlAlchemyUserBlockRepository(session).remove_block(
                blocker_user_id, blocked_user_id
            )
        async with session_factory() as session:
            assert (
                await SqlAlchemyUserBlockRepository(session).contains(
                    blocker_user_id, blocked_user_id
                )
                is False
            )
    finally:
        await _delete_users(runtime_engine, [blocker_user_id, blocked_user_id])


@pytest.mark.integration
async def test_block_list_cursor_is_owner_scoped_and_survives_new_sessions(
    runtime_engine: AsyncEngine,
) -> None:
    blocker_user_id, *blocked_user_ids = await _create_users(runtime_engine, 4)
    other_owner_id = blocked_user_ids.pop()
    session_factory = async_sessionmaker(runtime_engine, expire_on_commit=False)

    try:
        for blocked_user_id in blocked_user_ids:
            async with session_factory() as session:
                assert await SqlAlchemyUserBlockRepository(session).add_block(
                    blocker_user_id, blocked_user_id
                )

        async with session_factory() as session:
            repository = SqlAlchemyUserBlockRepository(session)
            first_page = await list_user_blocks(
                repository,
                blocker_user_id=blocker_user_id,
                query=UserBlockListQuery(limit=1),
            )
        assert len(first_page.blocks) == 1
        assert first_page.next_cursor == first_page.blocks[0].user_id

        async with session_factory() as session:
            repository = SqlAlchemyUserBlockRepository(session)
            second_page = await list_user_blocks(
                repository,
                blocker_user_id=blocker_user_id,
                query=UserBlockListQuery(limit=1, cursor=first_page.next_cursor),
            )
            assert first_page.blocks[0].user_id != second_page.blocks[0].user_id
            assert (
                await repository.find_cursor(other_owner_id, first_page.blocks[0].user_id) is None
            )
    finally:
        await _delete_users(runtime_engine, [blocker_user_id, other_owner_id, *blocked_user_ids])


@pytest.mark.integration
async def test_real_http_contract_survives_application_restart(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    from fastapi.testclient import TestClient

    blocker_user_id, blocked_user_id = await _create_users(runtime_engine, 2)
    identity = {"X-Discordia-User-Id": str(blocker_user_id)}

    try:
        with TestClient(create_app(integration_database.runtime)) as client:
            blocked = client.put(f"/api/v1/users/me/blocks/{blocked_user_id}", headers=identity)
        assert blocked.status_code == 204

        with TestClient(create_app(integration_database.runtime)) as client:
            state = client.get(f"/api/v1/users/me/blocks/{blocked_user_id}", headers=identity)
            decision = client.post(
                "/internal/v1/contact-decisions",
                json={
                    "initiator_user_id": str(blocked_user_id),
                    "recipient_user_id": str(blocker_user_id),
                },
            )
            unblocked = client.delete(
                f"/api/v1/users/me/blocks/{blocked_user_id}", headers=identity
            )

        assert state.status_code == 200
        assert state.json() == {"blocked": True}
        assert decision.status_code == 200
        assert decision.json() == {"allowed": False}
        assert unblocked.status_code == 204

        with TestClient(create_app(integration_database.runtime)) as client:
            reloaded_state = client.get(
                f"/api/v1/users/me/blocks/{blocked_user_id}", headers=identity
            )
        assert reloaded_state.json() == {"blocked": False}
    finally:
        await _delete_users(runtime_engine, [blocker_user_id, blocked_user_id])
