"""Verify moderation audit transactions, paging, and event deduplication in PostgreSQL."""

import asyncio
import json
import os
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from pydantic import SecretStr
from sqlalchemy import func, select, update

from app.core.config import RabbitMqSettings
from app.db.session import create_session_factory
from app.integrations.rabbitmq import RabbitMqCommunityTransport
from app.modules.community.community_events import (
    MODERATOR_MESSAGE_DELETED,
    InboundCommunityEventHandler,
)
from app.modules.community.models import (
    Channel,
    MemberMute,
    Membership,
    MembershipRole,
    ModerationAuditEntry,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.moderation_audit import encode_moderation_audit_cursor
from app.modules.community.moderation_audit_repository import (
    record_moderator_message_deletion,
)
from app.modules.community.moderation_repository import SqlAlchemyModerationRepository
from app.modules.community.repository import create_server_atomically

pytestmark = pytest.mark.integration


def _identity(user_id: UUID) -> dict[str, str]:
    return {"X-Discordia-User-Id": str(user_id)}


async def test_mute_and_ban_transitions_are_audited_and_pageable(
    invitation_client,
    invitation_community,
    runtime_engine,
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        ban_role = Role(
            server_id=community.server_id,
            name="Audit moderator",
            hierarchy_position=2,
        )
        session.add(ban_role)
        await session.flush([ban_role])
        session.add(RolePermission(role_id=ban_role.id, permission="ban_members"))
        session.add(
            MembershipRole(
                server_id=community.server_id,
                membership_id=community.memberships[community.inviter],
                role_id=ban_role.id,
            )
        )
    mute = await invitation_client.post(
        f"/api/v1/servers/{community.server_id}/members/"
        f"{community.memberships[community.peer]}/mutes",
        headers=_identity(community.owner),
        json={
            "request_id": str(uuid4()),
            "expires_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
            "reason": "private reason",
        },
    )
    assert mute.status_code == 201
    revoked_mute = await invitation_client.delete(
        f"/api/v1/servers/{community.server_id}/members/"
        f"{community.memberships[community.peer]}/mutes/{mute.json()['id']}",
        headers=_identity(community.owner),
    )
    assert revoked_mute.status_code == 204
    repeated_mute = await invitation_client.delete(
        f"/api/v1/servers/{community.server_id}/members/"
        f"{community.memberships[community.peer]}/mutes/{mute.json()['id']}",
        headers=_identity(community.owner),
    )
    assert repeated_mute.status_code == 204
    ban = await invitation_client.post(
        f"/api/v1/servers/{community.server_id}/bans",
        headers=_identity(community.owner),
        json={
            "user_id": str(community.peer),
            "request_id": str(uuid4()),
            "reason": "another private reason",
        },
    )
    assert ban.status_code == 201
    async with factory() as session:
        assert (
            await session.scalar(
                select(Membership.id).where(
                    Membership.server_id == community.server_id,
                    Membership.user_id == community.peer,
                )
            )
            is None
        )
    revoked_ban = await invitation_client.delete(
        f"/api/v1/servers/{community.server_id}/bans/{ban.json()['id']}",
        headers=_identity(community.owner),
    )
    assert revoked_ban.status_code == 200
    repeated_ban = await invitation_client.delete(
        f"/api/v1/servers/{community.server_id}/bans/{ban.json()['id']}",
        headers=_identity(community.owner),
    )
    assert repeated_ban.status_code == 200

    first = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}/moderation/audit",
        headers=_identity(community.owner),
        params={"limit": 2},
    )
    assert first.status_code == 200
    assert first.headers["Cache-Control"] == "no-store"
    assert [entry["action"] for entry in first.json()["entries"]] == [
        "user_ban_revoked",
        "user_banned",
    ]
    second = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}/moderation/audit",
        headers=_identity(community.owner),
        params={"limit": 2, "cursor": first.json()["next_cursor"]},
    )
    assert second.status_code == 200
    assert [entry["action"] for entry in second.json()["entries"]] == [
        "member_mute_revoked",
        "member_muted",
    ]
    assert second.json()["next_cursor"] is None
    entries = first.json()["entries"] + second.json()["entries"]
    assert {entry["target_user_id"] for entry in entries} == {str(community.peer)}
    assert {entry["actor_user_id"] for entry in entries} == {str(community.owner)}
    assert all(entry["channel_id"] is None and entry["message_id"] is None for entry in entries)
    assert all("reason" not in entry and "source_event_id" not in entry for entry in entries)

    for moderator in (community.administrator, community.inviter):
        authorized = await invitation_client.get(
            f"/api/v1/servers/{community.server_id}/moderation/audit",
            headers=_identity(moderator),
        )
        assert authorized.status_code == 200

    denied = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}/moderation/audit",
        headers=_identity(community.unprivileged),
    )
    assert denied.status_code == 403
    assert denied.headers["Cache-Control"] == "no-store"


async def test_timestamp_ties_use_uuid_and_foreign_cursor_is_rejected(
    invitation_client,
    invitation_community,
    runtime_engine,
    fixture_community_cleanup,
) -> None:
    community = invitation_community
    occurred_at = datetime(2026, 10, 31, 12, tzinfo=UTC)
    ids = [UUID(int=value) for value in (1, 2, 3)]
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add_all(
            [
                ModerationAuditEntry(
                    id=entry_id,
                    server_id=community.server_id,
                    action="user_banned",
                    actor_user_id=community.owner,
                    target_user_id=uuid4(),
                    occurred_at=occurred_at,
                )
                for entry_id in ids
            ]
        )

    page = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}/moderation/audit",
        headers=_identity(community.owner),
        params={"limit": 2},
    )
    assert [UUID(entry["id"]) for entry in page.json()["entries"]] == [ids[2], ids[1]]
    continued = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}/moderation/audit",
        headers=_identity(community.owner),
        params={"limit": 2, "cursor": page.json()["next_cursor"]},
    )
    assert [UUID(entry["id"]) for entry in continued.json()["entries"]] == [ids[0]]

    other = await invitation_client.post(
        "/api/v1/servers",
        headers=_identity(community.owner),
        json={"name": "Foreign audit cursor", "request_id": str(uuid4())},
    )
    assert other.status_code == 201
    other_server_id = UUID(other.json()["server"]["id"])
    fixture_community_cleanup.add(other_server_id)
    foreign_id = uuid4()
    async with factory.begin() as session:
        session.add(
            ModerationAuditEntry(
                id=foreign_id,
                server_id=other_server_id,
                action="user_banned",
                actor_user_id=community.owner,
                target_user_id=uuid4(),
                occurred_at=occurred_at,
            )
        )
    foreign = await invitation_client.get(
        f"/api/v1/servers/{community.server_id}/moderation/audit",
        headers=_identity(community.owner),
        params={"cursor": encode_moderation_audit_cursor(foreign_id)},
    )
    assert foreign.status_code == 422


async def test_uncommitted_mute_does_not_leave_audit_entry(
    invitation_community,
    runtime_engine,
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory() as session:
        repository = SqlAlchemyModerationRepository(session)
        assert await repository.lock_server(community.server_id)
        target = await repository.find_target(
            community.server_id,
            community.memberships[community.peer],
            lock=True,
        )
        assert target is not None
        await repository.insert_mute_with_event(
            server_id=community.server_id,
            membership_id=target.membership_id,
            target_user_id=target.user_id,
            actor_user_id=community.owner,
            request_id=uuid4(),
            reason=None,
            created_at=datetime.now(UTC),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        )
        await session.rollback()

    async with factory() as session:
        assert (
            await session.scalar(
                select(func.count())
                .select_from(ModerationAuditEntry)
                .where(ModerationAuditEntry.server_id == community.server_id)
            )
            == 0
        )
        assert (
            await session.scalar(
                select(func.count())
                .select_from(MemberMute)
                .where(MemberMute.server_id == community.server_id)
            )
            == 0
        )


async def test_concurrent_message_event_delivery_is_idempotent_and_conflicts_are_rejected(
    invitation_community,
    runtime_engine,
    fixture_community_cleanup,
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    source_event_id, channel_id, message_id = uuid4(), uuid4(), uuid4()
    occurred_at = datetime.now(UTC)

    async def deliver(*, changed_message_id=message_id):
        async with factory.begin() as session:
            return await record_moderator_message_deletion(
                session,
                source_event_id=source_event_id,
                server_id=community.server_id,
                channel_id=channel_id,
                message_id=changed_message_id,
                actor_user_id=community.owner,
                target_user_id=community.peer,
                occurred_at=occurred_at,
            )

    assert sorted(await asyncio.gather(deliver(), deliver())) == [False, True]
    with pytest.raises(ValueError, match="conflicts"):
        await deliver(changed_message_id=uuid4())
    async with factory() as session:
        entries = list(
            await session.scalars(
                select(ModerationAuditEntry).where(
                    ModerationAuditEntry.source_event_id == source_event_id
                )
            )
        )
    assert len(entries) == 1
    assert entries[0].action == "message_deleted_by_moderator"
    assert entries[0].message_id == message_id
    assert entries[0].target_user_id == community.peer

    async with factory.begin() as session:
        with pytest.raises(ValueError, match="unavailable server"):
            await record_moderator_message_deletion(
                session,
                source_event_id=uuid4(),
                server_id=uuid4(),
                channel_id=uuid4(),
                message_id=uuid4(),
                actor_user_id=community.owner,
                target_user_id=community.peer,
                occurred_at=occurred_at,
            )

    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name="Foreign channel owner",
            icon_url=None,
            user_id=uuid4(),
            request_id=uuid4(),
        )
        other_server_id = created.server.id
        fixture_community_cleanup.add(other_server_id)
        other_channel_id = await session.scalar(
            select(Channel.id).where(Channel.server_id == other_server_id)
        )
        assert other_channel_id is not None
        with pytest.raises(ValueError, match="foreign server channel"):
            await record_moderator_message_deletion(
                session,
                source_event_id=uuid4(),
                server_id=community.server_id,
                channel_id=other_channel_id,
                message_id=uuid4(),
                actor_user_id=community.owner,
                target_user_id=community.peer,
                occurred_at=occurred_at,
            )


async def test_suspended_server_audit_is_not_readable(
    invitation_client,
    invitation_community,
    runtime_engine,
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    try:
        async with factory.begin() as session:
            await session.execute(
                update(Server)
                .where(Server.id == community.server_id)
                .values(suspended_at=datetime.now(UTC), suspended_by_user_id=uuid4())
            )
        response = await invitation_client.get(
            f"/api/v1/servers/{community.server_id}/moderation/audit",
            headers=_identity(community.owner),
        )
        assert response.status_code == 404
    finally:
        async with factory.begin() as session:
            await session.execute(
                update(Server)
                .where(Server.id == community.server_id)
                .values(suspended_at=None, suspended_by_user_id=None)
            )


async def test_terminal_server_deletion_removes_server_scoped_audit(
    invitation_client,
    invitation_community,
    runtime_engine,
) -> None:
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    async with factory.begin() as session:
        session.add(
            ModerationAuditEntry(
                server_id=community.server_id,
                action="user_banned",
                actor_user_id=community.owner,
                target_user_id=community.peer,
                occurred_at=datetime.now(UTC),
            )
        )

    deleted = await invitation_client.post(
        f"/api/v1/servers/{community.server_id}/deletion",
        headers=_identity(community.owner),
        json={"confirm_server_name": "Invitation study group"},
    )
    assert deleted.status_code == 202
    async with factory() as session:
        assert (
            await session.scalar(
                select(func.count())
                .select_from(ModerationAuditEntry)
                .where(ModerationAuditEntry.server_id == community.server_id)
            )
            == 0
        )


@pytest.mark.skipif(
    os.getenv("RUN_RABBITMQ_INTEGRATION_TESTS") != "1",
    reason="set RUN_RABBITMQ_INTEGRATION_TESTS=1 with the isolated broker environment",
)
async def test_real_rabbitmq_delivery_commits_one_postgres_entry(
    invitation_community,
    runtime_engine,
) -> None:
    """Exercise the real durable queue when the isolated Infra broker is available."""
    community = invitation_community
    factory = create_session_factory(runtime_engine)
    settings = RabbitMqSettings(
        host=os.environ["RABBITMQ_HOST"],
        port=int(os.environ["RABBITMQ_PORT"]),
        user=os.environ["RABBITMQ_USER"],
        password=SecretStr(os.environ["RABBITMQ_PASSWORD"]),
    )
    handler = InboundCommunityEventHandler(factory)
    transport = RabbitMqCommunityTransport(settings, handler)
    event_id, channel_id, message_id = uuid4(), uuid4(), uuid4()
    occurred_at = datetime.now(UTC)
    body = json.dumps(
        {
            "id": str(event_id),
            "type": MODERATOR_MESSAGE_DELETED,
            "occurred_at": occurred_at.isoformat(),
            "payload": {
                "server_id": str(community.server_id),
                "channel_id": str(channel_id),
                "message_id": str(message_id),
                "actor_user_id": str(community.owner),
                "target_user_id": str(community.peer),
                "deleted_at": occurred_at.isoformat(),
            },
        }
    ).encode()
    try:
        await transport.start()
        await transport.publish(event_id, occurred_at, MODERATOR_MESSAGE_DELETED, body)
        await transport.publish(event_id, occurred_at, MODERATOR_MESSAGE_DELETED, body)
        for _ in range(50):
            async with factory() as session:
                count = await session.scalar(
                    select(func.count())
                    .select_from(ModerationAuditEntry)
                    .where(ModerationAuditEntry.source_event_id == event_id)
                )
            if count == 1:
                break
            await asyncio.sleep(0.1)
        assert count == 1
    finally:
        await transport.close()
