"""Persist community moderation and its access-invalidation event atomically.

The application service owns policy and commit timing. This adapter owns the
server-first PostgreSQL lock, server-scoped authority reads, database-time current
mute predicate, and coordinated mute/version/outbox writes. Consumers may receive
an event more than once, so its outbox identity remains stable across publication
retries and the payload tells them to requery Servers rather than trust a snapshot.
Durable user bans remove one current membership under the invitation fence. Their
audit survives cascading assignment/mute cleanup, and their removal payload uses
the existing membership contract rather than a second moderation event type.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, func, or_, select, true, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.live_events import (
    record_membership_live_events,
    record_mute_live_events,
    record_server_live_event,
    server_permission_audience,
)
from app.modules.community.models import (
    CommunityOutbox,
    MemberMute,
    Membership,
    MembershipRole,
    ModerationAuditEntry,
    Role,
    RolePermission,
    Server,
    ServerBan,
)
from app.modules.community.moderation import (
    MemberMuteDetails,
    ModeratableMember,
    ModeratableMute,
    ModerationActor,
    ModerationService,
    ModerationTarget,
    ServerBanDetails,
)
from app.modules.community.ownership_transfer_repository import (
    cancel_pending_for_membership,
)
from app.modules.community.server_metrics_repository import stage_membership_count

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


# Ban lists are readable only with this permission, so their events are too.
BAN_READERS = server_permission_audience("ban_members")


class SqlAlchemyModerationRepository:
    """Implement one moderation operation on the request's scoped transaction.

    Every mutation caller takes the Server row before target and mute rows. The
    ordering serializes cooperating community writers and makes the effective-mute
    check safe without a time-dependent uniqueness constraint. Closing an uncommitted
    request session rolls back the mute, access version, and outbox row together.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock_server(self, server_id: UUID, *, active_only: bool = False) -> bool:
        """Acquire the terminal fence; ban callers also conceal suspended communities."""
        statement = (
            select(Server.id)
            .where(Server.id == server_id, Server.deleted_at.is_(None))
            .with_for_update()
        )
        if active_only:
            statement = statement.where(Server.suspended_at.is_(None))
        return await self._session.scalar(statement) is not None

    async def find_actor(
        self, server_id: UUID, user_id: UUID, *, active_only: bool = False
    ) -> ModerationActor | None:
        """Read current authority together, optionally excluding suspended servers."""
        result = await self._session.execute(
            select(
                Membership.id,
                (Membership.id == Server.owner_membership_id).label("is_owner"),
                _permission_exists("administrator").label("is_administrator"),
                _permission_exists("ban_members").label("can_ban_members"),
                _highest_role_position().label("highest_role_position"),
                Server.access_version,
            )
            .select_from(Server)
            .join(Membership, Membership.server_id == Server.id)
            .where(
                Server.id == server_id,
                Membership.user_id == user_id,
                Server.suspended_at.is_(None) if active_only else True,
            )
        )
        row = result.one_or_none()
        return ModerationActor(*row) if row is not None else None

    async def find_target(
        self, server_id: UUID, membership_id: UUID, *, lock: bool = False
    ) -> ModerationTarget | None:
        """Resolve only a membership in this server and optionally lock its row."""
        statement = self._target_statement(server_id).where(Membership.id == membership_id)
        if lock:
            statement = statement.with_for_update(of=Membership)
        row = (await self._session.execute(statement)).one_or_none()
        return ModerationTarget(*row) if row is not None else None

    async def find_target_user(self, server_id: UUID, user_id: UUID) -> ModerationTarget | None:
        """Lock the user's current incarnation after the server mutation fence.

        A leave/rejoin before the command executes intentionally resolves the new
        membership. Hierarchy facts come from that same current scoped membership.
        """
        statement = (
            self._target_statement(server_id)
            .where(Membership.user_id == user_id)
            .with_for_update(of=Membership)
        )
        row = (await self._session.execute(statement)).one_or_none()
        return ModerationTarget(*row) if row is not None else None

    @staticmethod
    def _target_statement(server_id: UUID):
        """Keep target identity and hierarchy scoped consistently for both policies."""
        return (
            select(
                Membership.id,
                Membership.user_id,
                (Membership.id == Server.owner_membership_id).label("is_owner"),
                _highest_role_position().label("highest_role_position"),
            )
            .select_from(Server)
            .join(Membership, Membership.server_id == Server.id)
            .where(Server.id == server_id)
        )

    async def find_ban_by_request(
        self, server_id: UUID, actor_user_id: UUID, request_id: UUID
    ) -> ServerBanDetails | None:
        """Read retained retry state independently of the deleted target membership."""
        ban = await self._session.scalar(
            select(ServerBan).where(
                ServerBan.server_id == server_id,
                ServerBan.created_by_user_id == actor_user_id,
                ServerBan.request_id == request_id,
            )
        )
        return _ban_details(ban) if ban is not None else None

    async def find_current_ban(self, server_id: UUID, user_id: UUID) -> ServerBanDetails | None:
        """Use the active-user unique index without resolving a removed membership."""
        ban = await self._session.scalar(
            select(ServerBan).where(
                ServerBan.server_id == server_id,
                ServerBan.user_id == user_id,
                ServerBan.revoked_at.is_(None),
            )
        )
        return _ban_details(ban) if ban is not None else None

    async def find_ban(self, server_id: UUID, ban_id: UUID) -> ServerBanDetails | None:
        """Lock one retained same-server ban after the server fence and authority.

        Historical rows remain addressable for safe revocation retries. Looking up
        by ban ID, rather than current user state, prevents a delayed command from
        lifting a replacement ban. No target membership lookup is needed.
        """
        ban = await self._session.scalar(
            select(ServerBan)
            .where(ServerBan.server_id == server_id, ServerBan.id == ban_id)
            .with_for_update()
        )
        return _ban_details(ban) if ban is not None else None

    async def find_ban_cursor(self, server_id: UUID, ban_id: UUID) -> ServerBanDetails | None:
        """Read a retained ordering anchor after authorization, without a row lock.

        Scope the lookup to this server even for revoked rows. Their immutable
        creation position still allows continuation while active results change.
        This read must not reuse the mutation's locking find_ban operation.
        """
        ban = await self._session.scalar(
            select(ServerBan).where(ServerBan.server_id == server_id, ServerBan.id == ban_id)
        )
        return _ban_details(ban) if ban is not None else None

    async def list_active_bans(
        self, server_id: UUID, limit: int, anchor: ServerBanDetails | None
    ) -> list[ServerBanDetails]:
        """Read one bounded active page and a lookahead using the existing index.

        Creation time and UUID provide a deterministic descending order, including
        equal timestamps. Revocation can change later pages; this query promises
        no cross-request snapshot and stages no audit, membership or event writes.
        """
        statement = select(ServerBan).where(
            ServerBan.server_id == server_id, ServerBan.revoked_at.is_(None)
        )
        if anchor is not None:
            statement = statement.where(
                tuple_(ServerBan.created_at, ServerBan.id) < tuple_(anchor.created_at, anchor.id)
            )
        rows = await self._session.scalars(
            statement.order_by(ServerBan.created_at.desc(), ServerBan.id.desc()).limit(limit + 1)
        )
        return [_ban_details(ban) for ban in rows]

    async def revoke_ban(
        self, *, ban: ServerBanDetails, actor_user_id: UUID, changed_at: datetime
    ) -> ServerBanDetails:
        """Stage only the locked ban's paired audit fields, leaving commit to policy.

        The service has authorized the current actor under the server fence and
        resolved this active row with its lock. The update retains creation and
        retry identity; there is no membership or permission change to publish.
        Closing the scoped session before commit rolls back both audit fields.
        """
        updated = await self._session.scalar(
            update(ServerBan)
            .where(ServerBan.server_id == ban.server_id, ServerBan.id == ban.id)
            .values(revoked_at=changed_at, revoked_by_user_id=actor_user_id)
            .returning(ServerBan)
            .execution_options(populate_existing=True)
        )
        assert updated is not None
        self._add_audit(
            server_id=updated.server_id,
            action="user_ban_revoked",
            actor_user_id=actor_user_id,
            target_user_id=updated.user_id,
            occurred_at=changed_at,
        )
        await record_server_live_event(
            self._session, updated.server_id, BAN_READERS, "server.bans.changed", {}
        )
        return _ban_details(updated)

    async def insert_ban_with_event(
        self,
        *,
        server_id: UUID,
        target: ModerationTarget,
        actor_user_id: UUID,
        request_id: UUID,
        reason: str | None,
        created_at: datetime,
    ) -> ServerBanDetails:
        """Stage durable exclusion and membership removal as one transaction.

        The caller holds server then target locks and has excluded owner/self bans.
        A pending ownership proposal for this exact incarnation is cancelled before
        deletion, so a waiting acceptance observes one coherent winner under the
        same server fence. Deleting the incarnation cascades assignments and mutes,
        while the user-scoped ban survives. The outbox stores the removed ID without
        a foreign key; neither the event nor the API claims downstream eviction is
        complete. The daily membership snapshot shares the removal transaction.
        """
        ban = ServerBan(
            server_id=server_id,
            user_id=target.user_id,
            created_by_user_id=actor_user_id,
            request_id=request_id,
            reason=reason,
            created_at=created_at,
        )
        self._session.add(ban)
        self._add_audit(
            server_id=server_id,
            action="user_banned",
            actor_user_id=actor_user_id,
            target_user_id=target.user_id,
            occurred_at=created_at,
        )
        await self._session.flush([ban])
        await self.remove_member_with_event(
            server_id=server_id,
            target=target,
            actor_user_id=actor_user_id,
            changed_at=created_at,
        )
        await record_server_live_event(
            self._session, server_id, BAN_READERS, "server.bans.changed", {}
        )
        return _ban_details(ban)

    async def remove_member_with_event(
        self,
        *,
        server_id: UUID,
        target: ModerationTarget,
        actor_user_id: UUID,
        changed_at: datetime,
    ) -> None:
        """Stage the shared ban/expulsion removal inside the caller's transaction.

        The service holds the active server and exact target locks and has checked
        hierarchy. Cancel only this incarnation's pending ownership transfer, then
        cascade its roles and mutes. The same transaction increments access version,
        retains the removed identity in the outbox and refreshes the daily count.
        No ban is created here, so expulsion permits a later valid invitation.
        Failures roll back with the caller's session; success awaits its commit,
        never broker publication or socket eviction.
        """
        await cancel_pending_for_membership(
            self._session,
            server_id=server_id,
            membership_id=target.membership_id,
            resolved_at=changed_at,
        )
        await self._session.execute(
            delete(Membership).where(
                Membership.server_id == server_id, Membership.id == target.membership_id
            )
        )
        version = await self._next_access_version(server_id)
        self._add_membership_removed_event(server_id, target, actor_user_id, changed_at, version)
        await record_membership_live_events(
            self._session,
            server_id=server_id,
            user_id=target.user_id,
            membership_id=target.membership_id,
            present=False,
        )
        await self._session.flush()
        await stage_membership_count(self._session, server_id)

    def _add_membership_removed_event(
        self,
        server_id: UUID,
        target: ModerationTarget,
        actor_user_id: UUID,
        created_at: datetime,
        version: int,
    ) -> None:
        """Retain the removed incarnation in the existing membership wire contract.

        Ban audit, when present, stays in its own table; expulsion has no ban row.
        A stable outbox ID supports publication retries, and the version orders
        downstream read scopes. The existing consumer wire contract is unchanged.
        """
        self._session.add(
            CommunityOutbox(
                server_id=server_id,
                event_type="servers.membership_changed.v1",
                access_version=version,
                payload={
                    "server_id": str(server_id),
                    "user_id": str(target.user_id),
                    "membership_id": str(target.membership_id),
                    "present": False,
                    "access_version": version,
                    "actor_id": str(actor_user_id),
                    "changed_at": created_at.isoformat(),
                },
            )
        )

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
        """Return a keyset-bounded page of targets below the current actor."""
        target_position = _highest_role_position()
        current_mute = (
            select(MemberMute.id.label("mute_id"), MemberMute.expires_at)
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
                current_mute.c.expires_at,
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
                    ModeratableMute(id=row.mute_id, expires_at=row.expires_at)
                    if row.mute_id is not None
                    else None
                ),
            )
            for row in page
        ]
        next_cursor = page[-1].membership_id if len(rows) > limit and page else None
        return members, next_cursor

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
        self._add_audit(
            server_id=server_id,
            action="member_muted",
            actor_user_id=actor_user_id,
            target_user_id=target_user_id,
            occurred_at=created_at,
        )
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
        await record_mute_live_events(
            self._session,
            server_id=server_id,
            mute_id=mute.id,
            user_id=target_user_id,
            membership_id=membership_id,
            restricted=True,
            effective_until=expires_at,
        )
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
        self._add_audit(
            server_id=mute.server_id,
            action="member_mute_revoked",
            actor_user_id=actor_user_id,
            target_user_id=target_user_id,
            occurred_at=changed_at,
        )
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
        await record_mute_live_events(
            self._session,
            server_id=mute.server_id,
            mute_id=mute.id,
            user_id=target_user_id,
            membership_id=mute.membership_id,
            restricted=False,
            effective_until=None,
        )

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

    def _add_audit(
        self,
        *,
        server_id: UUID,
        action: str,
        actor_user_id: UUID,
        target_user_id: UUID,
        occurred_at: datetime,
    ) -> None:
        """Keep the immutable audit entry inside the authoritative transaction."""
        self._session.add(
            ModerationAuditEntry(
                server_id=server_id,
                action=action,
                actor_user_id=actor_user_id,
                target_user_id=target_user_id,
                occurred_at=occurred_at,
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


def _ban_details(ban: ServerBan) -> ServerBanDetails:
    """Detach retained audit state before the operation-scoped session closes."""
    return ServerBanDetails(
        id=ban.id,
        server_id=ban.server_id,
        user_id=ban.user_id,
        created_by_user_id=ban.created_by_user_id,
        request_id=ban.request_id,
        reason=ban.reason,
        created_at=ban.created_at,
        revoked_at=ban.revoked_at,
        revoked_by_user_id=ban.revoked_by_user_id,
    )
