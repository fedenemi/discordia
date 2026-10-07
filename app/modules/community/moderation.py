"""Coordinate membership-scoped temporary moderation in Servers.

This module owns authorization, hierarchy, retry, expiry, and commit policy. The
repository adapter owns PostgreSQL statements and row locks, while HTTP transport
maps only the stable policy failures. A mute changes effective ``send_messages``
and ``speak`` decisions without editing the member's underlying role grants.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID


class ModerationUnavailableError(Exception):
    """Conceal a missing server, actor membership, target membership, or mute."""


class ModerationPermissionDeniedError(Exception):
    """Reject a known member who lacks current moderation authority or hierarchy."""


class ActiveMuteConflictError(Exception):
    """Reject a different command while the target already has an effective mute."""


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
class ModeratableMember:
    """A target the current moderator may act on, with no audit-only fields."""

    membership_id: UUID
    user_id: UUID
    current_mute: MemberMuteDetails | None


class ModerationRepository(Protocol):
    """Describe the transactional persistence needed by temporary moderation.

    Mutations acquire the server row first, then read target and mute rows through
    this same operation-scoped transaction. The adapter stages the mute, monotonic
    access version, and invalidation event together; ``commit`` is the only success
    boundary. Reads evaluate current expiry in PostgreSQL so no cleanup job or cached
    application clock becomes permission authority.
    """

    async def lock_server(self, server_id: UUID) -> bool: ...

    async def find_actor(self, server_id: UUID, user_id: UUID) -> ModerationActor | None: ...

    async def find_target(
        self, server_id: UUID, membership_id: UUID, *, lock: bool = False
    ) -> ModerationTarget | None: ...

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
    """

    def __init__(
        self,
        repository: ModerationRepository,
        *,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._repository = repository
        self._clock = clock or (lambda: datetime.now(UTC))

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
        if mute.revoked_at is None:
            await self._repository.revoke_mute_with_event(
                mute_id=mute.id,
                actor_user_id=actor_user_id,
                changed_at=max(self._clock(), mute.created_at),
            )
        await self._repository.commit()

    async def list_members(
        self, server_id: UUID, actor_user_id: UUID, limit: int, cursor: UUID | None
    ) -> tuple[list[ModeratableMember], UUID | None]:
        """Return a bounded target page after rechecking current moderator authority.

        This projection is deliberately not a cached membership directory. Servers
        applies the same ownership, role, and hierarchy rule used by mutations so a
        client cannot turn a stale navigation affordance into target discovery.
        """
        actor = await self._repository.find_actor(server_id, actor_user_id)
        if actor is None:
            raise ModerationUnavailableError
        if not actor.can_moderate:
            raise ModerationPermissionDeniedError
        return await self._repository.list_moderatable_members(server_id, actor, limit, cursor)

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
        actor = await self._repository.find_actor(server_id, actor_user_id)
        if actor is None:
            raise ModerationUnavailableError
        if not actor.can_moderate:
            raise ModerationPermissionDeniedError
        target = await self._repository.find_target(server_id, membership_id, lock=lock_target)
        if target is None:
            raise ModerationUnavailableError
        if target.membership_id == actor.membership_id or target.is_owner:
            raise ModerationPermissionDeniedError
        if not actor.is_owner and self._rank(actor.highest_role_position) >= self._rank(
            target.highest_role_position
        ):
            raise ModerationPermissionDeniedError
        return actor, target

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
