"""Exercise settings schema evolution with real legacy rows and retained intents."""

import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import delete, insert, select, text, update
from sqlalchemy.exc import IntegrityError

from app.core import health
from app.modules.community.models import (
    CommunityOutbox,
    ModerationAuditEntry,
    Server,
    ServerFirstJoin,
    ServerMembershipDay,
)

pytestmark = pytest.mark.integration


def _migrate(database, *arguments, succeeds=True):
    result = subprocess.run(
        [sys.executable, "-m", "alembic", *arguments],
        cwd=Path(__file__).parents[2],
        env=database.migration_environment(),
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert (result.returncode == 0) is succeeds, result.stderr
    return result


async def test_settings_migration_preserves_active_and_terminal_legacy_roots(
    integration_database, runtime_engine, fixture_community_cleanup
):
    """Seed using frozen SQL because the current ORM describes the newer schema."""
    _migrate(integration_database, "downgrade", "0009_channel_ordering")
    server_ids = [uuid4(), uuid4()]
    try:
        async with runtime_engine.begin() as connection:
            for terminal, server_id in enumerate(server_ids):
                owner, membership, role = uuid4(), uuid4(), uuid4()
                await connection.execute(
                    text(
                        "INSERT INTO servers (id, name, icon_url, created_by_user_id, "
                        "creation_request_id, owner_membership_id, default_role_id, "
                        "access_version, order_version, deleted_at, deleted_by_user_id) "
                        "VALUES (:id, :name, :icon, :actor, :request, :membership, :role, "
                        "17, 29, :deleted_at, :deleted_by)"
                    ),
                    dict(
                        id=server_id,
                        name=f"Legacy settings {terminal}",
                        icon=None if terminal else "https://cdn.example/legacy.png",
                        actor=owner,
                        request=uuid4(),
                        membership=None if terminal else membership,
                        role=None if terminal else role,
                        deleted_at=datetime(2026, 10, 1, tzinfo=UTC) if terminal else None,
                        deleted_by=owner if terminal else None,
                    ),
                )
                if not terminal:
                    await connection.execute(
                        text("INSERT INTO memberships (id,server_id,user_id) VALUES (:id,:s,:u)"),
                        dict(id=membership, s=server_id, u=owner),
                    )
                    await connection.execute(
                        text(
                            "INSERT INTO roles (id,server_id,name,hierarchy_position) "
                            "VALUES (:id,:s,'Member',0)"
                        ),
                        dict(id=role, s=server_id),
                    )
            fixture_community_cleanup.update(server_ids)
            legacy = {
                row["id"]: dict(row)
                for row in (await connection.execute(text("SELECT * FROM servers"))).mappings()
                if row["id"] in server_ids
            }
            assert not all(
                (
                    await connection.exec_driver_sql(
                        health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                    )
                ).one()
            )

        _migrate(integration_database, "upgrade", "head")
        async with runtime_engine.connect() as connection:
            for row in (await connection.execute(select(Server.__table__))).mappings():
                if row["id"] in server_ids:
                    assert row["banner_url"] is None
                    assert row["settings_version"] == 1
                    assert {key: row[key] for key in legacy[row["id"]]} == legacy[row["id"]]
            assert all(
                (
                    await connection.exec_driver_sql(
                        health.SCHEMA_READINESS_QUERY, (health.EXPECTED_DATABASE_REVISION,)
                    )
                ).one()
            )

        # Remove only disposable derived rows before exercising the earlier
        # settings rollback a second time in this legacy-schema case.
        async with runtime_engine.begin() as connection:
            await connection.execute(delete(ServerMembershipDay))
            await connection.execute(delete(ModerationAuditEntry))
        _migrate(integration_database, "downgrade", "0009_channel_ordering")
        async with runtime_engine.connect() as connection:
            rows = (await connection.execute(text("SELECT * FROM servers"))).mappings()
            assert {row["id"]: dict(row) for row in rows if row["id"] in server_ids} == legacy
            # The old vocabulary must still reject settings events after downgrade.
            with pytest.raises(IntegrityError):
                async with connection.begin_nested():
                    await connection.execute(
                        insert(CommunityOutbox).values(
                            id=uuid4(),
                            server_id=server_ids[0],
                            access_version=17,
                            event_type="servers.settings_changed.v1",
                            payload={},
                        )
                    )
    finally:
        _migrate(integration_database, "upgrade", "head")


@pytest.mark.parametrize("version", [0, -1, None])
async def test_settings_revision_rejects_nonpositive_or_null_values(
    runtime_engine, invitation_community, version
):
    with pytest.raises(IntegrityError):
        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(Server)
                .where(Server.id == invitation_community.server_id)
                .values(settings_version=version)
            )


@pytest.mark.parametrize("kind", ["banner", "revision", "pending", "published", "failed"])
async def test_settings_downgrade_refuses_to_erase_data_or_any_retained_event(
    integration_database, runtime_engine, invitation_community, kind
):
    server_id = invitation_community.server_id
    event_id = uuid4()
    async with runtime_engine.begin() as connection:
        # Exercise the earlier settings guard without post-rollout metric history.
        await connection.execute(
            delete(ServerFirstJoin).where(ServerFirstJoin.server_id == server_id)
        )
        await connection.execute(
            delete(ServerMembershipDay).where(ServerMembershipDay.server_id == server_id)
        )
        if kind in {"banner", "revision"}:
            await connection.execute(
                update(Server)
                .where(Server.id == server_id)
                .values(
                    **(
                        {"banner_url": "https://cdn.example/banner.png"}
                        if kind == "banner"
                        else {"settings_version": 2}
                    )
                )
            )
        else:
            await connection.execute(
                insert(CommunityOutbox).values(
                    id=event_id,
                    server_id=server_id,
                    access_version=1,
                    event_type="servers.settings_changed.v1",
                    payload={"server_id": str(server_id), "settings_version": "1"},
                    **({f"{kind}_at": datetime.now(UTC)} if kind != "pending" else {}),
                )
            )
        before = (
            await connection.execute(select(Server.__table__).where(Server.id == server_id))
        ).one()
        events = (
            await connection.execute(
                select(CommunityOutbox.__table__).where(CommunityOutbox.server_id == server_id)
            )
        ).all()

    result = _migrate(integration_database, "downgrade", "0009_channel_ordering", succeeds=False)
    reason = "revisions" if kind == "revision" else "events"
    message = (
        "cannot downgrade while server banners"
        if kind == "banner"
        else f"cannot downgrade while server settings {reason}"
    )
    assert message in result.stderr
    async with runtime_engine.connect() as connection:
        assert (
            await connection.scalar(text("SELECT version_num FROM alembic_version"))
            == "0020_merge_investigation_indexes"
        )
        assert (
            await connection.execute(select(Server.__table__).where(Server.id == server_id))
        ).one() == before
        assert (
            await connection.execute(
                select(CommunityOutbox.__table__).where(CommunityOutbox.server_id == server_id)
            )
        ).all() == events


async def test_settings_outbox_vocabulary_preserves_the_existing_allowlist(
    runtime_engine, invitation_community
):
    async with runtime_engine.connect() as connection:
        for event_type in (
            "servers.membership_changed.v1",
            "servers.permissions_changed.v1",
            "servers.channel_deleted.v1",
            "servers.access_changed.v1",
            "servers.server_deleted.v1",
            "servers.settings_changed.v1",
        ):
            async with connection.begin_nested():
                await connection.execute(
                    insert(CommunityOutbox).values(
                        id=uuid4(),
                        server_id=invitation_community.server_id,
                        event_type=event_type,
                        access_version=1,
                        payload={},
                    )
                )
        with pytest.raises(IntegrityError):
            async with connection.begin_nested():
                await connection.execute(
                    insert(CommunityOutbox).values(
                        id=uuid4(),
                        server_id=invitation_community.server_id,
                        event_type="servers.unknown.v1",
                        access_version=1,
                        payload={},
                    )
                )
