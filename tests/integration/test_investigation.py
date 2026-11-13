"""Verify staff dossier reads, ordering and index usage against real PostgreSQL."""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import text, update
from sqlalchemy.ext.asyncio import create_async_engine

from app.core import health
from app.db.session import create_session_factory
from app.modules.community.administration import AdministrativeActor
from app.modules.community.investigation import (
    InvestigationServerNotFoundError,
    read_server_investigation,
    read_user_investigation,
)
from app.modules.community.investigation_repository import SqlAlchemyInvestigationRepository
from app.modules.community.models import (
    Membership,
    ModerationAuditEntry,
    ModerationReport,
    Server,
)
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration
BASE = datetime(2026, 10, 1, tzinfo=UTC)
STAFF = AdministrativeActor(uuid4(), True)


async def _community(factory, cleanup, name, owner):
    async with factory.begin() as session:
        created = await create_server_atomically(
            session, name=name, icon_url=None, user_id=owner, request_id=uuid4()
        )
        cleanup.add(created.server.id)
    return created.server.id


def _report(server_id, target, minutes, *, message=False, status="pending"):
    resolved = BASE + timedelta(minutes=minutes + 1) if status != "pending" else None
    return ModerationReport(
        server_id=server_id,
        reporter_user_id=uuid4(),
        request_id=uuid4(),
        target_type="message" if message else "user",
        target_user_id=target,
        channel_id=uuid4() if message else None,
        message_id=uuid4() if message else None,
        message_created_at=BASE if message else None,
        reason="Spam links",
        status=status,
        created_at=BASE + timedelta(minutes=minutes),
        resolved_at=resolved,
        resolved_by_user_id=uuid4() if resolved else None,
    )


def _entry(server_id, target, minutes, action="member_muted"):
    return ModerationAuditEntry(
        server_id=server_id,
        action=action,
        actor_user_id=uuid4(),
        target_user_id=target,
        occurred_at=BASE + timedelta(minutes=minutes),
    )


async def test_dossiers_compose_cross_server_evidence(runtime_engine, fixture_community_cleanup):
    factory = create_session_factory(runtime_engine)
    target, owner = uuid4(), uuid4()
    first = await _community(factory, fixture_community_cleanup, "Investigated one", owner)
    second = await _community(factory, fixture_community_cleanup, "Investigated two", target)
    async with factory.begin() as session:
        session.add(Membership(server_id=first, user_id=target, joined_at=BASE))
        session.add_all(
            [
                _report(first, target, 1, status="dismissed"),
                _report(second, target, 3, message=True),
                _report(first, uuid4(), 2, status="reviewed"),
                _entry(first, target, 1, "user_banned"),
                _entry(second, target, 4),
                _entry(first, uuid4(), 5),
            ]
        )
        await session.execute(
            update(Server)
            .where(Server.id == second)
            .values(suspended_at=BASE, suspended_by_user_id=uuid4())
        )

    async with factory() as session:
        user = await read_user_investigation(
            SqlAlchemyInvestigationRepository(session), STAFF, target
        )
    assert [item.server_id for item in user.memberships] == [second, first]
    assert [(item.is_owner, item.suspended_at is not None) for item in user.memberships] == [
        (True, True),
        (False, False),
    ]
    assert [report.server_id for report in user.reports] == [second, first]
    assert user.reports[0].target.type == "message"
    assert user.reports[0].target.author_user_id == target
    assert [(entry.server_id, entry.action) for entry in user.moderation_actions] == [
        (second, "member_muted"),
        (first, "user_banned"),
    ]
    assert not (user.more_memberships or user.more_reports or user.more_moderation_actions)

    async with factory() as session:
        dossier = await read_server_investigation(
            SqlAlchemyInvestigationRepository(session), STAFF, first
        )
    assert dossier.server.name == "Investigated one"
    assert dossier.server.member_count == 2
    assert dossier.server.owner_user_id == owner
    assert [report.status for report in dossier.reports] == ["reviewed", "dismissed"]
    assert len(dossier.moderation_actions) == 2
    assert dossier.moderation_actions[0].occurred_at > dossier.moderation_actions[1].occurred_at


async def test_deleted_or_unknown_servers_have_no_dossier(
    runtime_engine, fixture_community_cleanup
):
    factory = create_session_factory(runtime_engine)
    server_id = await _community(factory, fixture_community_cleanup, "Deleted", uuid4())
    async with factory.begin() as session:
        await session.execute(
            update(Server)
            .where(Server.id == server_id)
            .values(
                deleted_at=BASE,
                deleted_by_user_id=uuid4(),
                owner_membership_id=None,
                default_role_id=None,
            )
        )
    for missing in (server_id, uuid4()):
        async with factory() as session:
            with pytest.raises(InvestigationServerNotFoundError):
                await read_server_investigation(
                    SqlAlchemyInvestigationRepository(session), STAFF, missing
                )
    async with factory() as session:
        unknown = await read_user_investigation(
            SqlAlchemyInvestigationRepository(session), STAFF, uuid4()
        )
    assert unknown.memberships == unknown.reports == unknown.moderation_actions == []


@pytest.mark.parametrize(
    ("table", "index"),
    [
        ("moderation_reports", "ix_moderation_reports_target_created_at_id"),
        ("moderation_audit_entries", "ix_moderation_audit_entries_target_occurred_at_id"),
    ],
)
async def test_cross_server_lookups_can_use_target_indexes(runtime_engine, table, index):
    order = "created_at" if table == "moderation_reports" else "occurred_at"
    async with runtime_engine.connect() as connection:
        await connection.execute(text("SET LOCAL enable_seqscan = off"))
        plan = "\n".join(
            await connection.scalars(
                text(
                    f"EXPLAIN SELECT * FROM {table} WHERE target_user_id = :user "  # noqa: S608
                    f"ORDER BY {order} DESC, id DESC LIMIT 21"
                ),
                {"user": uuid4()},
            )
        )
    assert index in plan


@pytest.mark.parametrize(
    ("table", "index", "replacement"),
    [
        ("moderation_reports", "ix_moderation_reports_target_created_at_id", None),
        (
            "moderation_reports",
            "ix_moderation_reports_target_created_at_id",
            "(created_at, target_user_id, id)",
        ),
        ("moderation_audit_entries", "ix_moderation_audit_entries_target_occurred_at_id", None),
    ],
)
async def test_readiness_requires_investigation_indexes(
    integration_database, table, index, replacement
):
    engine = create_async_engine(integration_database.migration.url)
    try:
        async with engine.connect() as connection:
            transaction = await connection.begin()
            try:
                before = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert all(before.one())
                await connection.execute(text(f"DROP INDEX {index}"))
                if replacement:
                    await connection.execute(text(f"CREATE INDEX {index} ON {table} {replacement}"))
                after = await connection.exec_driver_sql(
                    health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                )
                assert not all(after.one())
            finally:
                await transaction.rollback()
    finally:
        await engine.dispose()
