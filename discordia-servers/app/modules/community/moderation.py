"""Coordinate temporary mutes, expulsion and durable community bans in Servers.

This module owns authorization, hierarchy, retry, expiry, and commit policy. The
repository adapter owns PostgreSQL statements and row locks, while HTTP transport
maps only the stable policy failures. A mute changes effective ``send_messages``
and ``speak`` decisions without editing the member's underlying role grants.
A user-scoped ban removes the current membership and survives its deletion to
prevent invitation reentry; its removal event is published after the commit.
Revocation retains the ban audit without membership, version or event effects;
only a later valid invitation redemption creates a new membership incarnation.
Expulsion removes only the selected incarnation without creating durable exclusion;
an old authorized retry cannot affect a new membership for the same user.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from app.core.action_log import log_action


class ModerationUnavailableError(Exception):
    """Conceal a missing server, actor membership, target membership, or mute."""


class ModerationPermissionDeniedError(Exception):
    """Reject a known member who lacks current moderation authority or hierarchy."""


class ActiveMuteConflictError(Exception):
    """Reject a different command while the target already has an effective mute."""


class ServerBanConflictError(Exception):
    """Reject changed retry input or another command against an active ban."""


class InvalidBanListCursorError(Exception):
    """Reject an absent or foreign-server anchor without exposing its audit."""


class InvalidMuteExpiryError(Exception):
    """Reject a new mute whose absolute expiry is no longer in the future."""


@dataclass(frozen=True, slots=True)
class ModerationActor:
    """Carry current authority derived from one membership and its role grants."""

    membership_id: UUID
    is_owner: bool
    is_administrator: bool
    can_ban_members: bool
    highest_role_position: int | None
    access_version: int = 1

    @property
    def can_moderate(self) -> bool:
        """Use the existing owner, administrator, or ban-members capability."""
        return self.is_owner or self.is_administrator or self.can_ban_members


@dataclass(frozen=True, slots=True)
class ModerationTarget:
    """Carry target identity and hierarchy facts scoped to one current membership."""

    membership_id: UUID
    user_id: UUID
    is_owner: bool
    highest_role_position: int | None


@dataclass(frozen=True, slots=True)
class MemberMuteDetails:
    """Expose retained mute state without treating expired history as current."""

    id: UUID
    server_id: UUID
    membership_id: UUID
    created_by_user_id: UUID
    request_id: UUID
    reason: str | None
    created_at: datetime
    expires_at: datetime
    revoked_at: datetime | None
    revoked_by_user_id: UUID | None


@dataclass(frozen=True, slots=True)
class ModeratableMute:
    """Expose only the effective mute fields required by member controls."""

    id: UUID
    expires_at: datetime


@dataclass(frozen=True, slots=True)
class ModeratableMember:
    """A target the current moderator may act on, without audit-only fields."""

    membership_id: UUID
    user_id: UUID
    current_mute: ModeratableMute | None


@dataclass(frozen=True, slots=True)
class ServerBanDetails:
    """Retain user-scoped audit and retry identity after membership removal.

    A ban survives the membership it removes. Revocation keeps this row, so an
    exact retry returns its retained state rather than creating a replacement ban.
    Only currently authorized moderators may receive these audit fields.
    """

    id: UUID
    server_id: UUID
    user_id: UUID
    created_by_user_id: UUID
    request_id: UUID
    reason: str | None
    created_at: datetime
    revoked_at: datetime | None
    revoked_by_user_id: UUID | None


class ModerationRepository(Protocol):
    """Describe transactional persistence for mutes and durable user bans.

    Mutations acquire the server row first, then read target, mute or ban rows through
    this same operation-scoped transaction. The adapter stages the mute, monotonic
    access version, and invalidation event together; ``commit`` is the only success
    boundary. Reads evaluate current expiry in PostgreSQL so no cleanup job or cached
    application clock becomes permission authority.
    Ban writes cooperate with invitation redemption's active-server fence and stage
    membership removal with their version and event; ban audit does not depend on
    that deleted incarnation. ``active_only`` adds suspension checks for ban flows
    without changing the established mute boundary.
    ``find_ban`` locks one retained same-server row after current authorization;
    revocation stages audit alone and cannot readmit a user or lift a newer ban.
    Catalog reads use an unlocked retained cursor and at most ``limit + 1`` active
    rows. The service trims the lookahead; neither read commits or freezes later pages.
    """

    async def lock_server(self, server_id: UUID, *, active_only: bool = False) -> bool: ...

    async def find_actor(
        self, server_id: UUID, user_id: UUID, *, active_only: bool = False
    ) -> ModerationActor | None: ...

    async def find_target_user(self, server_id: UUID, user_id: UUID) -> ModerationTarget | None: ...

    async def find_ban_by_request(
        self, server_id: UUID, actor_user_id: UUID, request_id: UUID
    ) -> ServerBanDetails | None: ...

    async def find_current_ban(self, server_id: UUID, user_id: UUID) -> ServerBanDetails | None: ...

    async def find_ban(self, server_id: UUID, ban_id: UUID) -> ServerBanDetails | None: ...

    async def find_ban_cursor(self, server_id: UUID, ban_id: UUID) -> ServerBanDetails | None: ...

    async def list_active_bans(
        self, server_id: UUID, limit: int, anchor: ServerBanDetails | None
    ) -> list[ServerBanDetails]: ...

    async def revoke_ban(
        self, *, ban: ServerBanDetails, actor_user_id: UUID, changed_at: datetime
    ) -> ServerBanDetails: ...

    async def insert_ban_with_event(
        self,
        *,
        server_id: UUID,
        target: ModerationTarget,
        actor_user_id: UUID,
        request_id: UUID,
        reason: str | None,
        created_at: datetime,
    ) -> ServerBanDetails: ...

    async def find_target(
        self, server_id: UUID, membership_id: UUID, *, lock: bool = False
    ) -> ModerationTarget | None: ...

    async def remove_member_with_event(
        self,
        *,
        server_id: UUID,
        target: ModerationTarget,
        actor_user_id: UUID,
        changed_at: datetime,
    ) -> None: ...

    async def find_by_request(
        self, server_id: UUID, actor_user_id: UUID, request_id: UUID
    ) -> MemberMuteDetails | None: ...

    async def find_current(
        self, server_id: UUID, membership_id: UUID, *, lock: bool = False
    ) -> MemberMuteDetails | None: ...

    async def find_mute(
        self,
        server_id: UUID,
        membership_id: UUID,
        mute_id: UUID,
        *,
        lock: bool = False,
    ) -> MemberMuteDetails | None: ...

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
    ) -> MemberMuteDetails: ...

    async def revoke_mute_with_event(
        self, *, mute_id: UUID, actor_user_id: UUID, changed_at: datetime
    ) -> None: ...

    async def commit(self) -> None: ...

    async def list_moderatable_members(
        self, server_id: UUID, actor: ModerationActor, limit: int, cursor: UUID | None
    ) -> tuple[list[ModeratableMember], UUID | None]: ...


class ModerationService:
    """Apply current authority and hierarchy before committing moderation state.

    The controllable clock exists because the inclusive expiry boundary is a
    business rule. Server-first locking serializes cooperating membership, role,
    and moderation mutations; it also makes the application check for one current
    mute safe despite the rule depending on database time. Broker delivery is not
    part of success: the committed outbox row carries the durable invalidation.
    Bans use the same hierarchy rule but retain user-scoped retry state independently
    of the removed membership. Exact retries recheck actor capability, then return
    that retained row without applying the ban again, including after revocation.
    """

    def __init__(
        self,
        repository: ModerationRepository,
        *,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._repository = repository
        self._clock = clock or (lambda: datetime.now(UTC))

    async def kick_member(self, server_id: UUID, actor_user_id: UUID, membership_id: UUID) -> None:
        """Expel one incarnation under current authority, without banning reentry.

        The server-first fence serializes role changes, joins and removals. Actor
        authorization precedes the exact target lookup, including retries. Missing
        incarnations are unchanged successes: a delayed retry must never discover
        and remove the same user's later rejoin. Existing self/owner and strict
        hierarchy guards apply only when that exact target is still present.
        Removal, version, event and metric commit together; downstream eviction
        remains asynchronous and does not revoke the user's login session.
        """
        if not await self._repository.lock_server(server_id, active_only=True):
            raise ModerationUnavailableError
        actor = await self._authorize_actor(server_id, actor_user_id, active_only=True)
        target = await self._repository.find_target(server_id, membership_id, lock=True)
        if target is not None:
            self._require_target(actor, target)
            await self._repository.remove_member_with_event(
                server_id=server_id,
                target=target,
                actor_user_id=actor_user_id,
                changed_at=self._clock(),
            )
        await self._repository.commit()
        if target is not None:
            log_action(
                "Member kicked",
                server_id=server_id,
                membership_id=membership_id,
                target_user_id=target.user_id,
                actor_user_id=actor_user_id,
            )

    async def apply_ban(
        self,
        server_id: UUID,
        actor_user_id: UUID,
        target_user_id: UUID,
        *,
        request_id: UUID,
        reason: str | None,
    ) -> tuple[ServerBanDetails, bool]:
        """Ban the user's current incarnation under the invitation mutation fence.

        Current authority precedes retry lookup; an exact retry precedes target
        lookup because success removes that membership. A different active command
        conflicts. The ban, membership removal, access version and durable event
        commit together; broker delivery and socket eviction happen later.
        """
        if not await self._repository.lock_server(server_id, active_only=True):
            raise ModerationUnavailableError
        actor = await self._authorize_actor(server_id, actor_user_id)
        normalized_reason = self._normalize_reason(reason)
        replay = await self._repository.find_ban_by_request(server_id, actor_user_id, request_id)
        if replay is not None:
            if replay.user_id != target_user_id or replay.reason != normalized_reason:
                raise ServerBanConflictError
            await self._repository.commit()
            return replay, False
        if await self._repository.find_current_ban(server_id, target_user_id):
            raise ServerBanConflictError
        target = await self._repository.find_target_user(server_id, target_user_id)
        self._require_target(actor, target)
        assert target is not None
        result = await self._repository.insert_ban_with_event(
            server_id=server_id,
            target=target,
            actor_user_id=actor_user_id,
            request_id=request_id,
            reason=normalized_reason,
            created_at=self._clock(),
        )
        await self._repository.commit()
        log_action(
            "Member banned",
            server_id=server_id,
            ban_id=result.id,
            target_user_id=target_user_id,
            actor_user_id=actor_user_id,
        )
        return result, True

    async def current_ban(
        self, server_id: UUID, actor_user_id: UUID, target_user_id: UUID
    ) -> ServerBanDetails:
        """Read an active user ban without requiring the removed membership.

        Current active-server membership and moderation capability authorize audit
        reads. Target hierarchy is a creation rule: its membership no longer exists.
        This read changes no state and is not a lease against a later revocation.
        """
        await self._authorize_actor(server_id, actor_user_id, active_only=True)
        current = await self._repository.find_current_ban(server_id, target_user_id)
        if current is None:
            raise ModerationUnavailableError
        return current

    async def list_bans(
        self, server_id: UUID, actor_user_id: UUID, *, limit: int, cursor: UUID | None
    ) -> tuple[list[ServerBanDetails], UUID | None]:
        """Authorize every page before resolving its retained server-scoped anchor.

        The cursor marks creation order, not active state: revoking its ban keeps
        that position usable. Each page observes current rows without locking or
        committing. Neither pagination nor access_version freezes a catalog across
        requests, and target membership/hierarchy is irrelevant to this audit read.
        """
        await self._authorize_actor(server_id, actor_user_id, active_only=True)
        anchor = None
        if cursor is not None:
            anchor = await self._repository.find_ban_cursor(server_id, cursor)
            if anchor is None:
                raise InvalidBanListCursorError
        rows = await self._repository.list_active_bans(server_id, limit, anchor)
        page = rows[:limit]
        return page, page[-1].id if len(rows) > limit else None

    async def revoke_ban(
        self, server_id: UUID, actor_user_id: UUID, ban_id: UUID
    ) -> ServerBanDetails:
        """Lift one retained ban without readmitting its user or touching newer bans.

        The active server lock precedes current actor authorization and the scoped
        ban lock, sharing invitation redemption's fence. Any current moderator may
        revoke; target hierarchy cannot depend on the membership the ban removed.
        Replays still require authority and preserve the first revocation's audit.
        Only revocation audit changes: membership, access versions and events belong
        to a later successful invitation join. Success follows database commit.
        """
        if not await self._repository.lock_server(server_id, active_only=True):
            raise ModerationUnavailableError
        await self._authorize_actor(server_id, actor_user_id, active_only=True)
        ban = await self._repository.find_ban(server_id, ban_id)
        if ban is None:
            raise ModerationUnavailableError
        revoking = ban.revoked_at is None
        if revoking:
            ban = await self._repository.revoke_ban(
                ban=ban,
                actor_user_id=actor_user_id,
                changed_at=max(self._clock(), ban.created_at),
            )
        await self._repository.commit()
        if revoking:
            log_action(
                "Ban revoked",
                server_id=server_id,
                ban_id=ban_id,
                target_user_id=ban.user_id,
                actor_user_id=actor_user_id,
            )
        return ban

    async def apply(
        self,
        server_id: UUID,
        actor_user_id: UUID,
        membership_id: UUID,
        *,
        request_id: UUID,
        expires_at: datetime,
        reason: str | None,
    ) -> tuple[MemberMuteDetails, bool]:
        """Create one effective mute or return the exact committed retry result."""
        await self._lock_server(server_id)
        _, target = await self._authorize_target(
            server_id, actor_user_id, membership_id, lock_target=True
        )
        normalized_reason = self._normalize_reason(reason)
        replay = await self._repository.find_by_request(server_id, actor_user_id, request_id)
        if replay is not None:
            self._require_exact_replay(replay, membership_id, expires_at, normalized_reason)
            await self._repository.commit()
            return replay, False

        created_at = self._clock()
        if expires_at <= created_at:
            raise InvalidMuteExpiryError
        if await self._repository.find_current(server_id, membership_id, lock=True):
            raise ActiveMuteConflictError
        result = await self._repository.insert_mute_with_event(
            server_id=server_id,
            membership_id=membership_id,
            target_user_id=target.user_id,
            actor_user_id=actor_user_id,
            request_id=request_id,
            reason=normalized_reason,
            created_at=created_at,
            expires_at=expires_at,
        )
        await self._repository.commit()
        log_action(
            "Member muted",
            server_id=server_id,
            mute_id=result.id,
            membership_id=membership_id,
            target_user_id=target.user_id,
            actor_user_id=actor_user_id,
        )
        return result, True

    async def current(
        self, server_id: UUID, actor_user_id: UUID, membership_id: UUID
    ) -> MemberMuteDetails:
        """Return only an effective mute after rechecking current moderator authority."""
        await self._authorize_target(server_id, actor_user_id, membership_id)
        current = await self._repository.find_current(server_id, membership_id)
        if current is None:
            raise ModerationUnavailableError
        return current

    async def revoke(
        self,
        server_id: UUID,
        actor_user_id: UUID,
        membership_id: UUID,
        mute_id: UUID,
    ) -> None:
        """Revoke one retained mute idempotently without touching newer mute rows."""
        await self._lock_server(server_id)
        await self._authorize_target(server_id, actor_user_id, membership_id, lock_target=True)
        mute = await self._repository.find_mute(server_id, membership_id, mute_id, lock=True)
        if mute is None:
            raise ModerationUnavailableError
        revoking = mute.revoked_at is None
        if revoking:
            await self._repository.revoke_mute_with_event(
                mute_id=mute.id,
                actor_user_id=actor_user_id,
                changed_at=max(self._clock(), mute.created_at),
            )
        await self._repository.commit()
        if revoking:
            log_action(
                "Mute revoked",
                server_id=server_id,
                mute_id=mute_id,
                membership_id=membership_id,
                actor_user_id=actor_user_id,
            )

    async def list_members(
        self, server_id: UUID, actor_user_id: UUID, limit: int, cursor: UUID | None
    ) -> tuple[int, list[ModeratableMember], UUID | None]:
        """Return one bounded page after current capability and hierarchy checks."""
        actor = await self._authorize_actor(server_id, actor_user_id)
        members, next_cursor = await self._repository.list_moderatable_members(
            server_id, actor, limit, cursor
        )
        return actor.access_version, members, next_cursor

    async def _lock_server(self, server_id: UUID) -> None:
        """Acquire the shared community mutation fence before mutable authority reads."""
        if not await self._repository.lock_server(server_id):
            raise ModerationUnavailableError

    async def _authorize_target(
        self,
        server_id: UUID,
        actor_user_id: UUID,
        membership_id: UUID,
        *,
        lock_target: bool = False,
    ) -> tuple[ModerationActor, ModerationTarget]:
        """Require current capability and a strictly lower-ranked non-owner target."""
        actor = await self._authorize_actor(server_id, actor_user_id)
        target = await self._repository.find_target(server_id, membership_id, lock=lock_target)
        self._require_target(actor, target)
        assert target is not None
        return actor, target

    async def _authorize_actor(
        self, server_id: UUID, actor_user_id: UUID, *, active_only: bool = False
    ) -> ModerationActor:
        """Check current membership and capability before discovering target state."""
        actor = (
            await self._repository.find_actor(server_id, actor_user_id, active_only=True)
            if active_only
            else await self._repository.find_actor(server_id, actor_user_id)
        )
        if actor is None:
            raise ModerationUnavailableError
        if not actor.can_moderate:
            raise ModerationPermissionDeniedError
        return actor

    def _require_target(self, actor: ModerationActor, target: ModerationTarget | None) -> None:
        """Share self, owner and strict hierarchy guards for all targeted moderation.

        Administrator grants capability without bypassing rank. Owner authority
        bypasses rank only; neither self-expulsion nor removing the owner is safe.
        """
        if target is None:
            raise ModerationUnavailableError
        if target.membership_id == actor.membership_id or target.is_owner:
            raise ModerationPermissionDeniedError
        if not actor.is_owner and self._rank(actor.highest_role_position) >= self._rank(
            target.highest_role_position
        ):
            raise ModerationPermissionDeniedError

    @staticmethod
    def _rank(position: int | None) -> float:
        """Treat positive lower positions as stronger and the base role as last."""
        return float(position) if position is not None and position > 0 else float("inf")

    @staticmethod
    def _normalize_reason(reason: str | None) -> str | None:
        """Store optional human context without leading or trailing whitespace."""
        normalized = reason.strip() if reason is not None else ""
        return normalized or None

    @staticmethod
    def _require_exact_replay(
        replay: MemberMuteDetails,
        membership_id: UUID,
        expires_at: datetime,
        reason: str | None,
    ) -> None:
        """Prevent one retry identity from being reused for a different command."""
        if (
            replay.membership_id != membership_id
            or replay.expires_at != expires_at
            or replay.reason != reason
        ):
            raise ActiveMuteConflictError
