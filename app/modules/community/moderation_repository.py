"""Persist temporary moderation and its access-invalidation event atomically.

The application service owns policy and commit timing. This adapter owns the
server-first PostgreSQL lock, server-scoped authority reads, database-time current
mute predicate, and coordinated mute/version/outbox writes. Consumers may receive
an event more than once, so its outbox identity remains stable across publication
retries and the payload tells them to requery Servers rather than trust a snapshot.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import func, or_, select, true, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import (
    CommunityOutbox,
    MemberMute,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)
from app.modules.community.moderation import (
    MemberMuteDetails,
    ModeratableMember,
    ModerationActor,
    ModerationService,
    ModerationTarget,
)

_RESTRICTED_PERMISSIONS = ["send_messages", "speak"]


def _permission_exists(permission: str):
    """Build a correlated existence check for one current membership grant."""
    return (
        select(RolePermission.role_id)
        .join(MembershipRole, MembershipRole.role_id == RolePermission.role_id)
        .where(
            MembershipRole.server_id == Server.id,
            MembershipRole.membership_id == Membership.id,
            RolePermission.permission == permission,
        )
        .exists()
    )


def _highest_role_position():
    """Return the strongest positive position, leaving base-only members at zero."""
    strongest = (
        select(func.min(Role.hierarchy_position))
        .select_from(MembershipRole)
        .join(Role, Role.id == MembershipRole.role_id)
        .where(
            MembershipRole.server_id == Server.id,
            MembershipRole.membership_id == Membership.id,
            Role.hierarchy_position > 0,
        )
        .correlate(Server, Membership)
        .scalar_subquery()
    )
    return func.coalesce(strongest, 0)


class SqlAlchemyModerationRepository:
    """Implement one moderation operation on the request's scoped transaction.

    Every mutation caller takes the Server row before target and mute rows. The
    ordering serializes cooperating community writers and makes the effective-mute
    check safe without a time-dependent uniqueness constraint. Closing an uncommitted
    request session rolls back the mute, access version, and outbox row together.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock_server(self, server_id: UUID) -> bool:
        """Acquire the common community mutation fence before authority reads."""
        return (
            await self._session.scalar(
                select(Server.id).where(Server.id == server_id).with_for_update()
            )
            is not None
        )

    async def find_actor(self, server_id: UUID, user_id: UUID) -> ModerationActor | None:
        """Read current membership, moderation grants, and hierarchy together."""
        result = await self._session.execute(
            select(
                Membership.id,
                (Membership.id == Server.owner_membership_id).label("is_owner"),
                _permission_exists("administrator").label("is_administrator"),
                _permission_exists("ban_members").label("can_ban_members"),
                _highest_role_position().label("highest_role_position"),
            )
            .select_from(Server)
            .join(Membership, Membership.server_id == Server.id)
            .where(Server.id == server_id, Membership.user_id == user_id)
        )
        row = result.one_or_none()
        return ModerationActor(*row) if row is not None else None

    async def find_target(
        self, server_id: UUID, membership_id: UUID, *, lock: bool = False
    ) -> ModerationTarget | None:
        """Resolve only a membership in this server and optionally lock its row."""
        statement = (
            select(
                Membership.id,
                Membership.user_id,
                (Membership.id == Server.owner_membership_id).label("is_owner"),
                _highest_role_position().label("highest_role_position"),
            )
            .select_from(Server)
            .join(Membership, Membership.server_id == Server.id)
            .where(Server.id == server_id, Membership.id == membership_id)
        )
        if lock:
            statement = statement.with_for_update(of=Membership)
        row = (await self._session.execute(statement)).one_or_none()
        return ModerationTarget(*row) if row is not None else None

    async def find_by_request(
        self, server_id: UUID, actor_user_id: UUID, request_id: UUID
    ) -> MemberMuteDetails | None:
        """Find retained retry state after the caller has locked the server."""
        mute = await self._session.scalar(
            select(MemberMute).where(
                MemberMute.server_id == server_id,
                MemberMute.created_by_user_id == actor_user_id,
                MemberMute.request_id == request_id,
            )
        )
        return _mute_details(mute) if mute is not None else None

    async def find_current(
        self, server_id: UUID, membership_id: UUID, *, lock: bool = False
    ) -> MemberMuteDetails | None:
        """Evaluate the exclusive expiry boundary using PostgreSQL current time."""
        statement = select(MemberMute).where(
            MemberMute.server_id == server_id,
            MemberMute.membership_id == membership_id,
            MemberMute.revoked_at.is_(None),
            MemberMute.expires_at > func.clock_timestamp(),
        )
        if lock:
            statement = statement.with_for_update()
        mute = await self._session.scalar(
            statement.order_by(MemberMute.created_at.desc(), MemberMute.id.desc()).limit(1)
        )
        return _mute_details(mute) if mute is not None else None

    async def find_mute(
        self,
        server_id: UUID,
        membership_id: UUID,
        mute_id: UUID,
        *,
        lock: bool = False,
    ) -> MemberMuteDetails | None:
        """Resolve one retained row so revocation cannot target a newer mute."""
        statement = select(MemberMute).where(
            MemberMute.id == mute_id,
            MemberMute.server_id == server_id,
            MemberMute.membership_id == membership_id,
        )
        if lock:
            statement = statement.with_for_update()
        mute = await self._session.scalar(statement)
        return _mute_details(mute) if mute is not None else None

    async def list_moderatable_members(
        self, server_id: UUID, actor: ModerationActor, limit: int, cursor: UUID | None
    ) -> tuple[list[ModeratableMember], UUID | None]:
        """Return one safe target page and its next membership position.

        Target eligibility is recomputed from the same live role facts as a mute
        command. The query includes only the effective mute summary, never its
        actor or reason, so this UI projection cannot disclose moderation audit data.
        """
        target_position = _highest_role_position()
        current_mute = (
            select(
                MemberMute.id.label("mute_id"),
                MemberMute.created_by_user_id,
                MemberMute.request_id,
                MemberMute.reason,
                MemberMute.created_at,
                MemberMute.expires_at,
                MemberMute.revoked_at,
                MemberMute.revoked_by_user_id,
            )
            .where(
                MemberMute.server_id == server_id,
                MemberMute.membership_id == Membership.id,
                MemberMute.revoked_at.is_(None),
                MemberMute.expires_at > func.clock_timestamp(),
            )
            .order_by(MemberMute.created_at.desc(), MemberMute.id.desc())
            .limit(1)
            .lateral("current_mute")
        )
        statement = (
            select(
                Membership.id.label("membership_id"),
                Membership.user_id,
                current_mute.c.mute_id,
                current_mute.c.created_by_user_id,
                current_mute.c.request_id,
                current_mute.c.reason,
                current_mute.c.created_at,
                current_mute.c.expires_at,
                current_mute.c.revoked_at,
                current_mute.c.revoked_by_user_id,
            )
            .select_from(Server)
            .join(Membership, Membership.server_id == Server.id)
            .outerjoin(current_mute, true())
            .where(
                Server.id == server_id,
                Membership.id != actor.membership_id,
                Membership.id != Server.owner_membership_id,
            )
        )
        if not actor.is_owner:
            actor_rank = ModerationService._rank(actor.highest_role_position)
            if actor_rank == float("inf"):
                return [], None
            statement = statement.where(or_(target_position == 0, target_position > actor_rank))
        if cursor is not None:
            statement = statement.where(Membership.id > cursor)
        rows = list(
            (await self._session.execute(statement.order_by(Membership.id).limit(limit + 1))).all()
        )
        page = rows[:limit]
        members = [
            ModeratableMember(
                membership_id=row.membership_id,
                user_id=row.user_id,
                current_mute=(
                    MemberMuteDetails(
                        id=row.mute_id,
                        server_id=server_id,
                        membership_id=row.membership_id,
                        created_by_user_id=row.created_by_user_id,
                        request_id=row.request_id,
                        reason=row.reason,
                        created_at=row.created_at,
                        expires_at=row.expires_at,
                        revoked_at=row.revoked_at,
                        revoked_by_user_id=row.revoked_by_user_id,
                    )
                    if row.mute_id is not None
                    else None
                ),
            )
            for row in page
        ]
        return (
            members,
            page[-1].membership_id if len(rows) > limit and page else None,
        )

    async def insert_mute_with_event(
        self,
        *,
        server_id: UUID,
        membership_id: UUID,
        target_user_id: UUID,
        actor_user_id: UUID,
        request_id: UUID,
        reason: str | None,
        created_at: datetime,
        expires_at: datetime,
    ) -> MemberMuteDetails:
        """Stage mute state, access fence, and restriction event as one unit."""
        mute = MemberMute(
            server_id=server_id,
            membership_id=membership_id,
            created_by_user_id=actor_user_id,
            request_id=request_id,
            reason=reason,
            created_at=created_at,
            expires_at=expires_at,
        )
        self._session.add(mute)
        await self._session.flush([mute])
        version = await self._next_access_version(server_id)
        self._add_event(
            mute=mute,
            target_user_id=target_user_id,
            actor_user_id=actor_user_id,
            changed_at=created_at,
            access_version=version,
            restricted=True,
        )
        await self._session.flush()
        return _mute_details(mute)

    async def revoke_mute_with_event(
        self, *, mute_id: UUID, actor_user_id: UUID, changed_at: datetime
    ) -> None:
        """Stage a specific revocation and its invalidation under the held locks."""
        row = (
            await self._session.execute(
                select(MemberMute, Membership.user_id)
                .join(
                    Membership,
                    (Membership.server_id == MemberMute.server_id)
                    & (Membership.id == MemberMute.membership_id),
                )
                .where(MemberMute.id == mute_id)
                .with_for_update(of=MemberMute)
            )
        ).one()
        mute, target_user_id = row
        mute.revoked_at = changed_at
        mute.revoked_by_user_id = actor_user_id
        version = await self._next_access_version(mute.server_id)
        self._add_event(
            mute=mute,
            target_user_id=target_user_id,
            actor_user_id=actor_user_id,
            changed_at=changed_at,
            access_version=version,
            restricted=False,
        )
        await self._session.flush()

    async def _next_access_version(self, server_id: UUID) -> int:
        """Advance the server fence inside the same moderation transaction."""
        return (
            await self._session.execute(
                update(Server)
                .where(Server.id == server_id)
                .values(access_version=Server.access_version + 1)
                .returning(Server.access_version)
            )
        ).scalar_one()

    def _add_event(
        self,
        *,
        mute: MemberMute,
        target_user_id: UUID,
        actor_user_id: UUID,
        changed_at: datetime,
        access_version: int,
        restricted: bool,
    ) -> None:
        """Persist invalidation facts; consumers must still requery Servers."""
        self._session.add(
            CommunityOutbox(
                server_id=mute.server_id,
                event_type="servers.permissions_changed.v1",
                access_version=access_version,
                payload={
                    "server_id": str(mute.server_id),
                    "user_id": str(target_user_id),
                    "membership_id": str(mute.membership_id),
                    "access_version": access_version,
                    "permissions": _RESTRICTED_PERMISSIONS,
                    "restricted": restricted,
                    "effective_until": mute.expires_at.isoformat() if restricted else None,
                    "actor_id": str(actor_user_id),
                    "changed_at": changed_at.isoformat(),
                },
            )
        )

    async def commit(self) -> None:
        """Make state, version, and outbox intent observable together."""
        await self._session.commit()


def _mute_details(mute: MemberMute) -> MemberMuteDetails:
    """Detach retained mute fields from the operation-scoped ORM session."""
    return MemberMuteDetails(
        id=mute.id,
        server_id=mute.server_id,
        membership_id=mute.membership_id,
        created_by_user_id=mute.created_by_user_id,
        request_id=mute.request_id,
        reason=mute.reason,
        created_at=mute.created_at,
        expires_at=mute.expires_at,
        revoked_at=mute.revoked_at,
        revoked_by_user_id=mute.revoked_by_user_id,
    )
