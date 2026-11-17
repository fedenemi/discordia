"""Verify suspension gates all member entry points while retaining community content."""

import base64
import hashlib
import secrets
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.db.session import create_session_factory
from app.modules.community.administration import AdministrativeActor
from app.modules.community.invitations import InvitationService, InvitationUnavailableError
from app.modules.community.models import (
    Channel,
    CommunityOutbox,
    Invitation,
    Membership,
    MembershipRole,
    Server,
)
from app.modules.community.repository import (
    SqlAlchemyInvitationRepository,
    create_server_atomically,
    find_internal_channel_access,
    find_server_for_member,
    find_visible_text_channels,
    list_servers_for_member,
)
from app.modules.community.suspension import reactivate_server, suspend_server
from app.modules.community.suspension_repository import SqlAlchemyServerSuspensionRepository

pytestmark = pytest.mark.integration


async def test_suspend_blocks_member_access_and_invitation_redemption_without_data_loss(
    runtime_engine,
    fixture_community_cleanup,
) -> None:
    factory = create_session_factory(runtime_engine)
    owner, member, staff, newcomer = (uuid4() for _ in range(4))
    raw_token = secrets.token_bytes(32)
    token = base64.urlsafe_b64encode(raw_token).rstrip(b"=").decode("ascii")

    async with factory.begin() as session:
        created = await create_server_atomically(
            session,
            name="Suspension study group",
            icon_url=None,
            user_id=owner,
            request_id=uuid4(),
        )
        server_id = created.server.id
        fixture_community_cleanup.add(server_id)
        member_membership = Membership(server_id=server_id, user_id=member)
        session.add(member_membership)
        await session.flush()
        session.add(
            MembershipRole(
                server_id=server_id,
                membership_id=member_membership.id,
                role_id=created.role.id,
            )
        )
        session.add(
            Invitation(
                server_id=server_id,
                created_by_user_id=owner,
                token_hash=hashlib.sha256(raw_token).digest(),
            )
        )

    acted_at = datetime(2026, 10, 4, 15, tzinfo=UTC)
    async with factory() as session:
        response = await suspend_server(
            SqlAlchemyServerSuspensionRepository(session),
            AdministrativeActor(staff, True),
            server_id,
            "Pending investigation",
            clock=lambda: acted_at,
        )

    assert response.suspended is True
    assert response.access_version == 2

    async with factory() as session:
        assert await find_server_for_member(session, owner, server_id) is None
        assert await list_servers_for_member(session, member, 50, None) == []
        general = await session.scalar(
            select(Channel).where(Channel.server_id == server_id, Channel.name == "general")
        )
        assert general is not None
        assert (
            await find_internal_channel_access(
                session,
                user_id=member,
                server_id=server_id,
                channel_id=general.id,
                permission="view_channels",
            )
            is None
        )
        assert (
            await find_visible_text_channels(
                session,
                user_id=member,
                server_id=server_id,
                limit=50,
                cursor_created_at=None,
                cursor_channel_id=None,
            )
            is None
        )
        with pytest.raises(InvitationUnavailableError):
            await InvitationService(
                SqlAlchemyInvitationRepository(session), "https://discordia.example/invite"
            ).redeem(newcomer, token)

        server = await session.get(Server, server_id)
        assert server.suspended_at == acted_at
        assert server.suspended_by_user_id == staff
        assert server.suspension_reason == "Pending investigation"
        assert (
            await session.scalar(
                select(func.count()).select_from(Channel).where(Channel.server_id == server_id)
            )
            == 2
        )
        assert (
            await session.scalar(
                select(func.count())
                .select_from(Membership)
                .where(Membership.server_id == server_id)
            )
            == 2
        )
        event = await session.scalar(
            select(CommunityOutbox).where(
                CommunityOutbox.server_id == server_id,
                CommunityOutbox.event_type == "servers.access_changed.v1",
            )
        )
        assert event.access_version == 2
        assert event.payload == {
            "server_id": str(server_id),
            "access_version": 2,
            "suspended": True,
            "actor_user_id": str(staff),
            "acted_at": acted_at.isoformat(),
        }

    async with factory() as session:
        first = await reactivate_server(
            SqlAlchemyServerSuspensionRepository(session),
            AdministrativeActor(staff, True),
            server_id,
            clock=lambda: acted_at,
        )
    async with factory() as session:
        repeated = await reactivate_server(
            SqlAlchemyServerSuspensionRepository(session),
            AdministrativeActor(staff, True),
            server_id,
            clock=lambda: acted_at,
        )

    assert first == repeated
    assert first.suspended is False
    assert first.access_version == 3

    async with factory() as session:
        assert (await find_server_for_member(session, member, server_id)).id == server_id
        general = await session.scalar(
            select(Channel).where(Channel.server_id == server_id, Channel.name == "general")
        )
        assert general is not None
        assert (
            await find_internal_channel_access(
                session,
                user_id=member,
                server_id=server_id,
                channel_id=general.id,
                permission="view_channels",
            )
            is not None
        )
        assert (
            await session.scalar(
                select(func.count())
                .select_from(CommunityOutbox)
                .where(
                    CommunityOutbox.server_id == server_id,
                    CommunityOutbox.event_type == "servers.access_changed.v1",
                )
            )
            == 2
        )


@pytest.mark.asyncio
async def test_suspension_changes_tell_staff_once_and_repeats_tell_nobody(
    runtime_engine, fixture_community_cleanup
):
    """The Backoffice directory follows a suspension made in another staff session."""
    session_factory = create_session_factory(runtime_engine)
    owner, staff = uuid4(), uuid4()
    acted_at = datetime.now(UTC)
    async with session_factory.begin() as session:
        created = await create_server_atomically(
            session, name="Staff cue", icon_url=None, user_id=owner, request_id=uuid4()
        )
        server_id = created.server.id
        fixture_community_cleanup.add(server_id)

    async def set_state(suspended: bool) -> None:
        async with session_factory() as session:
            repository = SqlAlchemyServerSuspensionRepository(session)
            await repository.set_suspension(
                server_id=server_id,
                actor_user_id=staff,
                suspended=suspended,
                reason="Pending investigation" if suspended else None,
                acted_at=acted_at,
            )
            await repository.commit()

    await set_state(True)
    await set_state(True)
    await set_state(False)

    async with session_factory() as session:
        payloads = (
            await session.scalars(
                select(CommunityOutbox.payload)
                .where(
                    CommunityOutbox.server_id == server_id,
                    CommunityOutbox.event_type == "servers.live_dispatch.v1",
                    CommunityOutbox.payload["event"].astext == "staff.servers.changed",
                )
                .order_by(CommunityOutbox.id)
            )
        ).all()
    assert (
        payloads
        == [
            {
                "audience": {"kind": "staff"},
                "event": "staff.servers.changed",
                "data": {"server_id": str(server_id)},
            }
        ]
        * 2
    )
