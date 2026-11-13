from __future__ import annotations

import asyncio
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

import pytest
from sqlalchemy import (
    CheckConstraint,
    ForeignKeyConstraint,
    delete,
    func,
    insert,
    select,
    text,
    update,
)
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core import health
from app.core.config import HealthSettings
from app.core.factory import create_app
from app.modules.community.models import (
    Category,
    Channel,
    ChannelDeletion,
    CommunityOutbox,
    Invitation,
    Membership,
    MembershipRole,
    OwnershipTransfer,
    Role,
    RolePermission,
    Server,
    ServerBan,
)

if TYPE_CHECKING:
    from tests.conftest import IntegrationDatabase


@dataclass(frozen=True)
class CommunityIds:
    server_id: UUID
    owner_user_id: UUID
    owner_membership_id: UUID
    default_role_id: UUID


async def _create_community(
    connection: AsyncConnection,
    *,
    name: str = "Test Community",
) -> CommunityIds:
    identifiers = CommunityIds(uuid4(), uuid4(), uuid4(), uuid4())
    await connection.execute(
        insert(Server).values(
            id=identifiers.server_id,
            name=name,
            created_by_user_id=identifiers.owner_user_id,
            creation_request_id=uuid4(),
            owner_membership_id=identifiers.owner_membership_id,
            default_role_id=identifiers.default_role_id,
        )
    )
    await connection.execute(
        insert(Membership).values(
            id=identifiers.owner_membership_id,
            server_id=identifiers.server_id,
            user_id=identifiers.owner_user_id,
        )
    )
    await connection.execute(
        insert(Role).values(
            id=identifiers.default_role_id,
            server_id=identifiers.server_id,
            name="Base Role",
            hierarchy_position=0,
        )
    )
    return identifiers


async def _assert_integrity_error(
    connection: AsyncConnection,
    statement,
    expected_sqlstate: str,
) -> None:
    with pytest.raises(IntegrityError) as caught:
        async with connection.begin_nested():
            await connection.execute(statement)
    assert caught.value.orig.sqlstate == expected_sqlstate


@pytest.mark.integration
async def test_atomic_creation_satisfies_deferred_owner_and_default_role_constraints(
    database_connection: AsyncConnection,
) -> None:
    identifiers = await _create_community(database_connection)
    await database_connection.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
    await database_connection.execute(text("SET CONSTRAINTS ALL DEFERRED"))

    assert (
        await database_connection.scalar(
            select(Server.id).where(Server.id == identifiers.server_id)
        )
        == identifiers.server_id
    )


@pytest.mark.integration
async def test_invalid_deferred_owner_reference_fails_at_commit(
    runtime_engine: AsyncEngine,
) -> None:
    async with runtime_engine.connect() as connection:
        transaction = await connection.begin()
        await connection.execute(
            insert(Server).values(
                id=uuid4(),
                name="Invalid Final State",
                created_by_user_id=uuid4(),
                creation_request_id=uuid4(),
                owner_membership_id=uuid4(),
                default_role_id=uuid4(),
            )
        )
        with pytest.raises(IntegrityError) as caught:
            await transaction.commit()

    assert caught.value.orig.sqlstate == "23503"


@pytest.mark.integration
async def test_scoped_owner_default_category_and_assignment_references_reject_cross_server_ids(
    database_connection: AsyncConnection,
) -> None:
    first = await _create_community(database_connection, name="First Community")
    second = await _create_community(database_connection, name="Second Community")
    category_id = uuid4()
    member_id = uuid4()
    role_id = uuid4()
    await database_connection.execute(
        insert(Category).values(
            id=category_id,
            server_id=first.server_id,
            name="Category",
            position=0,
        )
    )
    await database_connection.execute(
        insert(Membership).values(
            id=member_id,
            server_id=first.server_id,
            user_id=uuid4(),
        )
    )
    await database_connection.execute(
        insert(Role).values(
            id=role_id,
            server_id=second.server_id,
            name="Custom Role",
            hierarchy_position=1,
        )
    )

    await _assert_integrity_error(
        database_connection,
        insert(Channel).values(
            id=uuid4(),
            server_id=second.server_id,
            category_id=category_id,
            name="cross-scope",
            kind="text",
            position=0,
        ),
        "23503",
    )
    await _assert_integrity_error(
        database_connection,
        insert(MembershipRole).values(
            server_id=first.server_id,
            membership_id=member_id,
            role_id=role_id,
        ),
        "23503",
    )

    for column, value, constraint_name in (
        (Server.owner_membership_id, second.owner_membership_id, "fk_servers_owner_membership"),
        (Server.default_role_id, second.default_role_id, "fk_servers_default_role"),
    ):
        with pytest.raises(IntegrityError) as caught:
            async with database_connection.begin_nested():
                await database_connection.execute(
                    update(Server).where(Server.id == first.server_id).values({column: value})
                )
                await database_connection.execute(
                    text(f"SET CONSTRAINTS {constraint_name} IMMEDIATE")
                )
        assert caught.value.orig.sqlstate == "23503"


@pytest.mark.integration
async def test_null_category_names_are_unique_within_one_server(
    database_connection: AsyncConnection,
) -> None:
    identifiers = await _create_community(database_connection)
    await database_connection.execute(
        insert(Channel).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            name="general",
            kind="text",
            position=0,
        )
    )
    await _assert_integrity_error(
        database_connection,
        insert(Channel).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            name="general",
            kind="voice",
            position=1,
        ),
        "23505",
    )


@pytest.mark.integration
async def test_category_names_are_unique_per_server_but_reusable_between_servers(
    database_connection: AsyncConnection,
) -> None:
    first = await _create_community(database_connection, name="First Community")
    second = await _create_community(database_connection, name="Second Community")
    await database_connection.execute(
        insert(Category).values(
            id=uuid4(),
            server_id=first.server_id,
            name="Study Rooms",
            position=0,
        )
    )

    await _assert_integrity_error(
        database_connection,
        insert(Category).values(
            id=uuid4(),
            server_id=first.server_id,
            name="Study Rooms",
            position=1,
        ),
        "23505",
    )
    await database_connection.execute(
        insert(Category).values(
            id=uuid4(),
            server_id=second.server_id,
            name="Study Rooms",
            position=0,
        )
    )


@pytest.mark.integration
@pytest.mark.parametrize("model", [Server, Category, Role])
async def test_display_names_reject_surrounding_whitespace(
    database_connection: AsyncConnection,
    model,
) -> None:
    identifiers = await _create_community(database_connection)
    values = {"id": uuid4(), "name": " padded "}
    if model is Server:
        values.update(
            created_by_user_id=uuid4(),
            creation_request_id=uuid4(),
            owner_membership_id=uuid4(),
            default_role_id=uuid4(),
        )
    else:
        values["server_id"] = identifiers.server_id
    if model is Category:
        values["position"] = 0
    if model is Role:
        values["hierarchy_position"] = 1

    await _assert_integrity_error(database_connection, insert(model).values(**values), "23514")


@pytest.mark.integration
async def test_invitation_ban_and_transfer_uniqueness(
    database_connection: AsyncConnection,
) -> None:
    identifiers = await _create_community(database_connection)
    invitation_id = uuid4()
    await database_connection.execute(
        insert(Invitation).values(
            id=invitation_id,
            server_id=identifiers.server_id,
            created_by_user_id=identifiers.owner_user_id,
            token_hash=b"i" * 32,
            max_uses=1,
            use_count=1,
        )
    )
    await _assert_integrity_error(
        database_connection,
        update(Invitation).where(Invitation.id == invitation_id).values(use_count=2),
        "23514",
    )

    banned_user_id = uuid4()
    first_ban_id = uuid4()
    await database_connection.execute(
        insert(ServerBan).values(
            id=first_ban_id,
            server_id=identifiers.server_id,
            user_id=banned_user_id,
            created_by_user_id=identifiers.owner_user_id,
            request_id=uuid4(),
        )
    )
    await _assert_integrity_error(
        database_connection,
        insert(ServerBan).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            user_id=banned_user_id,
            created_by_user_id=identifiers.owner_user_id,
            request_id=uuid4(),
        ),
        "23505",
    )
    await database_connection.execute(
        update(ServerBan)
        .where(ServerBan.id == first_ban_id)
        .values(revoked_at=func.now(), revoked_by_user_id=identifiers.owner_user_id)
    )
    await database_connection.execute(
        insert(ServerBan).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            user_id=banned_user_id,
            created_by_user_id=identifiers.owner_user_id,
            request_id=uuid4(),
        )
    )

    await database_connection.execute(
        insert(OwnershipTransfer).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            from_user_id=identifiers.owner_user_id,
            to_user_id=uuid4(),
            target_membership_id=uuid4(),
        )
    )
    await _assert_integrity_error(
        database_connection,
        insert(OwnershipTransfer).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            from_user_id=identifiers.owner_user_id,
            to_user_id=uuid4(),
            target_membership_id=uuid4(),
        ),
        "23505",
    )


@pytest.mark.integration
async def test_representative_community_checks_reject_invalid_rows(
    database_connection: AsyncConnection,
) -> None:
    identifiers = await _create_community(database_connection)
    now = datetime.now(UTC)
    invalid_rows = [
        insert(Invitation).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            created_by_user_id=identifiers.owner_user_id,
            token_hash=b"short",
        ),
        insert(Channel).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            name="Not-Normalized",
            kind="text",
            position=0,
        ),
        insert(Role).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            name="Invalid Position",
            hierarchy_position=-1,
        ),
        insert(RolePermission).values(
            role_id=identifiers.default_role_id,
            permission="unknown_permission",
        ),
        insert(ServerBan).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            user_id=uuid4(),
            created_by_user_id=identifiers.owner_user_id,
            request_id=uuid4(),
            revoked_at=now,
        ),
        insert(OwnershipTransfer).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            from_user_id=identifiers.owner_user_id,
            to_user_id=identifiers.owner_user_id,
            target_membership_id=uuid4(),
        ),
        insert(ChannelDeletion).values(
            channel_id=uuid4(),
            server_id=identifiers.server_id,
            access_version=1,
            requested_at=now,
            messages_purged_at=now - timedelta(seconds=1),
        ),
        insert(CommunityOutbox).values(
            id=uuid4(),
            server_id=identifiers.server_id,
            event_type="servers.membership_changed.v1",
            access_version=1,
            payload=[],
        ),
    ]

    for invalid_row in invalid_rows:
        await _assert_integrity_error(database_connection, invalid_row, "23514")


@pytest.mark.integration
async def test_partial_server_creation_rolls_back_atomically(runtime_engine: AsyncEngine) -> None:
    async with runtime_engine.connect() as connection:
        transaction = await connection.begin()
        identifiers = await _create_community(connection)
        await connection.execute(
            insert(Channel).values(
                id=uuid4(),
                server_id=identifiers.server_id,
                name="general",
                kind="text",
                position=0,
            )
        )
        await transaction.rollback()

    async with runtime_engine.connect() as connection:
        assert (
            await connection.scalar(select(Server.id).where(Server.id == identifiers.server_id))
            is None
        )


@pytest.mark.integration
async def test_concurrent_last_invitation_use_has_one_winner(
    runtime_engine: AsyncEngine,
) -> None:
    invitation_id = uuid4()
    async with runtime_engine.begin() as connection:
        identifiers = await _create_community(connection)
        await connection.execute(
            insert(Invitation).values(
                id=invitation_id,
                server_id=identifiers.server_id,
                created_by_user_id=identifiers.owner_user_id,
                token_hash=uuid4().bytes + uuid4().bytes,
                max_uses=1,
            )
        )

    async def consume() -> bool:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                select(Server.id).where(Server.id == identifiers.server_id).with_for_update()
            )
            invitation = (
                await connection.execute(
                    select(Invitation.use_count, Invitation.max_uses)
                    .where(Invitation.id == invitation_id)
                    .with_for_update()
                )
            ).one()
            if invitation.max_uses is not None and invitation.use_count >= invitation.max_uses:
                return False
            await connection.execute(
                update(Invitation)
                .where(Invitation.id == invitation_id)
                .values(use_count=Invitation.use_count + 1)
            )
            return True

    results = await asyncio.gather(consume(), consume())
    assert sum(results) == 1


@pytest.mark.integration
async def test_concurrent_channel_version_update_has_one_winner(
    runtime_engine: AsyncEngine,
) -> None:
    channel_id = uuid4()
    async with runtime_engine.begin() as connection:
        identifiers = await _create_community(connection)
        await connection.execute(
            insert(Channel).values(
                id=channel_id,
                server_id=identifiers.server_id,
                name="versioned",
                kind="text",
                position=0,
            )
        )

    async def rename(name: str) -> UUID | None:
        async with runtime_engine.begin() as connection:
            return await connection.scalar(
                update(Channel)
                .where(Channel.id == channel_id, Channel.version == 1)
                .values(name=name, version=Channel.version + 1)
                .returning(Channel.id)
            )

    results = await asyncio.gather(rename("first-name"), rename("second-name"))
    assert sum(result == channel_id for result in results) == 1


@pytest.mark.integration
async def test_channel_deletion_acknowledgement_is_idempotent(
    runtime_engine: AsyncEngine,
) -> None:
    channel_id = uuid4()
    async with runtime_engine.begin() as connection:
        identifiers = await _create_community(connection)
        await connection.execute(
            insert(ChannelDeletion).values(
                channel_id=channel_id,
                server_id=identifiers.server_id,
                requested_by_user_id=identifiers.owner_user_id,
                access_version=2,
            )
        )

    async def acknowledge() -> UUID | None:
        async with runtime_engine.begin() as connection:
            return await connection.scalar(
                update(ChannelDeletion)
                .where(
                    ChannelDeletion.channel_id == channel_id,
                    ChannelDeletion.messages_purged_at.is_(None),
                )
                .values(messages_purged_at=func.now())
                .returning(ChannelDeletion.channel_id)
            )

    results = await asyncio.gather(acknowledge(), acknowledge())
    assert sum(result == channel_id for result in results) == 1


@pytest.mark.integration
async def test_server_lock_orders_ban_before_a_concurrent_join(
    runtime_engine: AsyncEngine,
) -> None:
    target_user_id = uuid4()
    target_membership_id = uuid4()
    async with runtime_engine.begin() as connection:
        identifiers = await _create_community(connection)
        await connection.execute(
            insert(Membership).values(
                id=target_membership_id,
                server_id=identifiers.server_id,
                user_id=target_user_id,
            )
        )

    server_locked = asyncio.Event()
    release_ban = asyncio.Event()

    async def ban() -> None:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                select(Server.id).where(Server.id == identifiers.server_id).with_for_update()
            )
            server_locked.set()
            await connection.execute(
                insert(ServerBan).values(
                    id=uuid4(),
                    server_id=identifiers.server_id,
                    user_id=target_user_id,
                    created_by_user_id=identifiers.owner_user_id,
                    request_id=uuid4(),
                )
            )
            await connection.execute(
                delete(Membership).where(Membership.id == target_membership_id)
            )
            await release_ban.wait()

    async def join_if_allowed() -> bool:
        await server_locked.wait()
        async with runtime_engine.begin() as connection:
            await connection.execute(
                select(Server.id).where(Server.id == identifiers.server_id).with_for_update()
            )
            active_ban = await connection.scalar(
                select(ServerBan.id).where(
                    ServerBan.server_id == identifiers.server_id,
                    ServerBan.user_id == target_user_id,
                    ServerBan.revoked_at.is_(None),
                )
            )
            if active_ban is not None:
                return False
            await connection.execute(
                insert(Membership).values(
                    id=uuid4(),
                    server_id=identifiers.server_id,
                    user_id=target_user_id,
                )
            )
            return True

    ban_task = asyncio.create_task(ban())
    await server_locked.wait()
    join_task = asyncio.create_task(join_if_allowed())
    try:
        await asyncio.sleep(0.05)
        assert join_task.done() is False
    finally:
        release_ban.set()
        await ban_task

    assert await join_task is False


@pytest.mark.integration
async def test_server_lock_orders_departure_before_transfer_acceptance(
    runtime_engine: AsyncEngine,
) -> None:
    target_user_id = uuid4()
    target_membership_id = uuid4()
    transfer_id = uuid4()
    async with runtime_engine.begin() as connection:
        identifiers = await _create_community(connection)
        await connection.execute(
            insert(Membership).values(
                id=target_membership_id,
                server_id=identifiers.server_id,
                user_id=target_user_id,
            )
        )
        await connection.execute(
            insert(OwnershipTransfer).values(
                id=transfer_id,
                server_id=identifiers.server_id,
                from_user_id=identifiers.owner_user_id,
                to_user_id=target_user_id,
                target_membership_id=target_membership_id,
            )
        )

    server_locked = asyncio.Event()
    release_departure = asyncio.Event()

    async def depart() -> None:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                select(Server.id).where(Server.id == identifiers.server_id).with_for_update()
            )
            server_locked.set()
            await connection.execute(
                delete(Membership).where(Membership.id == target_membership_id)
            )
            await connection.execute(
                update(OwnershipTransfer)
                .where(OwnershipTransfer.id == transfer_id)
                .values(status="cancelled", resolved_at=func.now())
            )
            await release_departure.wait()

    async def accept_if_membership_still_matches() -> bool:
        await server_locked.wait()
        async with runtime_engine.begin() as connection:
            await connection.execute(
                select(Server.id).where(Server.id == identifiers.server_id).with_for_update()
            )
            membership_id = await connection.scalar(
                select(Membership.id).where(
                    Membership.id == target_membership_id,
                    Membership.server_id == identifiers.server_id,
                    Membership.user_id == target_user_id,
                )
            )
            return membership_id == target_membership_id

    departure_task = asyncio.create_task(depart())
    await server_locked.wait()
    acceptance_task = asyncio.create_task(accept_if_membership_still_matches())
    try:
        await asyncio.sleep(0.05)
        assert acceptance_task.done() is False
    finally:
        release_departure.set()
        await departure_task

    assert await acceptance_task is False


@pytest.mark.integration
async def test_non_owner_departure_cascades_assignments_but_retains_transfer_history(
    database_connection: AsyncConnection,
) -> None:
    identifiers = await _create_community(database_connection)
    member_id = uuid4()
    member_user_id = uuid4()
    role_id = uuid4()
    transfer_id = uuid4()
    await database_connection.execute(
        insert(Membership).values(
            id=member_id,
            server_id=identifiers.server_id,
            user_id=member_user_id,
        )
    )
    await database_connection.execute(
        insert(Role).values(
            id=role_id,
            server_id=identifiers.server_id,
            name="Assigned Role",
            hierarchy_position=1,
        )
    )
    await database_connection.execute(
        insert(MembershipRole).values(
            server_id=identifiers.server_id,
            membership_id=member_id,
            role_id=role_id,
        )
    )
    await database_connection.execute(
        insert(OwnershipTransfer).values(
            id=transfer_id,
            server_id=identifiers.server_id,
            from_user_id=identifiers.owner_user_id,
            to_user_id=member_user_id,
            target_membership_id=member_id,
            status="rejected",
            resolved_at=func.now(),
        )
    )

    await database_connection.execute(delete(Membership).where(Membership.id == member_id))

    assert (
        await database_connection.scalar(
            select(MembershipRole.membership_id).where(MembershipRole.membership_id == member_id)
        )
        is None
    )
    assert (
        await database_connection.scalar(
            select(OwnershipTransfer.id).where(OwnershipTransfer.id == transfer_id)
        )
        == transfer_id
    )


@pytest.mark.integration
async def test_owner_membership_departure_fails_at_commit(runtime_engine: AsyncEngine) -> None:
    async with runtime_engine.begin() as connection:
        identifiers = await _create_community(connection)

    async with runtime_engine.connect() as connection:
        transaction = await connection.begin()
        await connection.execute(
            delete(Membership).where(Membership.id == identifiers.owner_membership_id)
        )
        with pytest.raises(IntegrityError) as caught:
            await transaction.commit()

    assert caught.value.orig.sqlstate == "23503"


@pytest.mark.integration
async def test_database_constraint_names_match_mapped_names(
    database_connection: AsyncConnection,
) -> None:
    expected = {
        constraint.name
        for table in Server.metadata.tables.values()
        for constraint in table.constraints
        if isinstance(constraint, (CheckConstraint, ForeignKeyConstraint))
    }
    actual = set(
        (
            await database_connection.execute(
                text(
                    """
                    SELECT constraint_record.conname
                    FROM pg_catalog.pg_constraint AS constraint_record
                    JOIN pg_catalog.pg_class AS table_record
                      ON table_record.oid = constraint_record.conrelid
                    JOIN pg_catalog.pg_namespace AS schema_record
                      ON schema_record.oid = table_record.relnamespace
                    WHERE schema_record.nspname = 'public'
                      AND table_record.relname IN (
                          'servers', 'memberships', 'invitations', 'categories',
                          'channels', 'roles', 'role_permissions', 'membership_roles',
                          'server_bans', 'member_mutes', 'ownership_transfers',
                          'moderation_audit_entries',
                          'channel_deletions', 'server_deletions', 'community_outbox',
                          'server_first_joins', 'server_metrics_state', 'server_membership_days',
                          'channel_role_overrides', 'forbidden_words', 'custom_emojis',
                          'moderation_reports'
                      )
                      AND constraint_record.contype IN ('c', 'f')
                    """
                )
            )
        ).scalars()
    )

    assert actual == expected


@pytest.mark.integration
async def test_runtime_role_has_approved_dml_and_read_only_migration_history(
    runtime_engine: AsyncEngine,
) -> None:
    async with runtime_engine.connect() as connection:
        business_privileges = {
            table_name: {
                privilege: await connection.scalar(
                    text("SELECT has_table_privilege(current_user, :table_name, :privilege)"),
                    {"table_name": table_name, "privilege": privilege},
                )
                for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE")
            }
            for table_name in (
                "servers",
                "member_mutes",
                "moderation_audit_entries",
                "channel_role_overrides",
            )
        }
        history_privileges = {
            privilege: await connection.scalar(
                text("SELECT has_table_privilege(current_user, 'alembic_version', :privilege)"),
                {"privilege": privilege},
            )
            for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE")
        }

    assert all(
        granted
        for table_name, table_privileges in business_privileges.items()
        if table_name != "moderation_audit_entries"
        for granted in table_privileges.values()
    )
    assert business_privileges["moderation_audit_entries"] == {
        "SELECT": True,
        "INSERT": True,
        "UPDATE": False,
        "DELETE": True,
    }
    assert history_privileges == {
        "SELECT": True,
        "INSERT": False,
        "UPDATE": False,
        "DELETE": False,
    }


@pytest.mark.integration
@pytest.mark.parametrize(
    "statement",
    [
        "CREATE TABLE runtime_must_not_create (id integer)",
        "CREATE TEMPORARY TABLE runtime_must_not_create_temp (id integer)",
        "UPDATE alembic_version SET version_num = version_num WHERE false",
        "DELETE FROM alembic_version WHERE false",
    ],
)
async def test_runtime_role_cannot_mutate_schema_or_migration_history(
    runtime_engine: AsyncEngine,
    statement: str,
) -> None:
    with pytest.raises(DBAPIError) as caught:
        async with runtime_engine.begin() as connection:
            await connection.execute(text(statement))
    assert caught.value.orig.sqlstate == "42501"


@pytest.mark.integration
def test_alembic_reports_no_model_drift(integration_database: IntegrationDatabase) -> None:
    completed = subprocess.run(
        [sys.executable, "-m", "alembic", "check"],
        cwd=Path(__file__).parents[2],
        env=integration_database.migration_environment(),
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    assert completed.returncode == 0, "Alembic detected schema drift"


@pytest.mark.integration
def test_real_readiness_is_bounded_and_recovers(
    integration_database: IntegrationDatabase,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.testclient import TestClient

    original_query = health.SCHEMA_READINESS_QUERY
    bounded_settings = integration_database.runtime.model_copy(
        update={"health": HealthSettings(readiness_timeout_seconds=2)}
    )
    application = create_app(bounded_settings)

    with TestClient(application) as client:
        ready_response = client.get("/readyz")
        monkeypatch.setattr(
            health,
            "SCHEMA_READINESS_QUERY",
            "SELECT $1 = $1 AS revision_ready, pg_sleep(30) IS NULL AS schema_ready, "
            "true AS visibility_index_ready, true AS category_name_unique_ready, "
            "true AS member_mutes_index_ready, true AS ordering_constraints_ready, "
            "true AS settings_columns_ready, true AS settings_version_ready, "
            "true AS settings_events_ready",
        )
        started_at = time.monotonic()
        unavailable_response = client.get("/readyz")
        elapsed = time.monotonic() - started_at
        live_response = client.get("/livez")
        monkeypatch.setattr(health, "SCHEMA_READINESS_QUERY", original_query)
        recovered_response = client.get("/readyz")

    assert ready_response.status_code == 200
    assert unavailable_response.status_code == 503
    assert elapsed < 4
    assert live_response.status_code == 200
    assert recovered_response.status_code == 200


@pytest.mark.integration
async def test_category_uniqueness_migration_round_trip(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    """The category constraint is reversible without disturbing the visibility index."""

    async def migration_state() -> tuple[str, bool, bool]:
        async with runtime_engine.connect() as connection:
            row = await connection.execute(
                text(
                    "SELECT version_num, "
                    "to_regclass('public.ix_channels_server_text_created_at_id') "
                    "IS NOT NULL AS index_present, "
                    "EXISTS ("
                    "SELECT 1 FROM pg_constraint "
                    "WHERE conname = 'uq_categories_server_id_name'"
                    ") AS category_name_unique "
                    "FROM alembic_version"
                )
            )
            return row.one()

    def run_migration(*arguments: str, should_succeed: bool = True) -> None:
        completed = subprocess.run(
            [sys.executable, "-m", "alembic", *arguments],
            cwd=Path(__file__).parents[2],
            env=integration_database.migration_environment(),
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        if should_succeed:
            assert completed.returncode == 0, completed.stderr
        else:
            assert completed.returncode != 0

    assert await migration_state() == ("0020_merge_investigation_indexes", True, True)

    run_migration("downgrade", "0003_owner_membership_backfill")
    assert await migration_state() == ("0003_owner_membership_backfill", True, False)

    from fastapi.testclient import TestClient

    with TestClient(create_app(integration_database.runtime)) as client:
        assert client.get("/readyz").status_code == 503

    async with runtime_engine.begin() as connection:
        identifiers = await _create_community(connection, name="Legacy Categories")
    try:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                insert(Category),
                [
                    {
                        "id": uuid4(),
                        "server_id": identifiers.server_id,
                        "name": "Duplicate",
                    },
                    {
                        "id": uuid4(),
                        "server_id": identifiers.server_id,
                        "name": "Duplicate",
                    },
                ],
            )

        run_migration("upgrade", "head", should_succeed=False)
        assert await migration_state() == ("0003_owner_membership_backfill", True, False)
    finally:
        async with runtime_engine.begin() as connection:
            await connection.execute(
                delete(Category).where(Category.server_id == identifiers.server_id)
            )

    run_migration("upgrade", "head")
    assert await migration_state() == ("0020_merge_investigation_indexes", True, True)

    with TestClient(create_app(integration_database.runtime)) as client:
        assert client.get("/readyz").status_code == 200
