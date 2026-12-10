"""Own invitation policy without depending on HTTP or SQLAlchemy.

An invitation is permission to attempt a join, not a login credential. Users and
Gateway authenticate the caller; this module decides what that caller may manage
from current Servers-owned membership facts. The persistence contract keeps locks
and writes visible in the workflow while the request owns connection cleanup.
"""

import base64
import binascii
import hashlib
import re
import secrets
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Protocol
from uuid import UUID

from app.core.action_log import log_action


class InvitationUnavailableError(Exception):
    """Hide whether a server, permission, cursor, or invitation was unavailable."""


class InvalidInvitationExpiryError(Exception):
    """Reject a deadline that has passed by the time creation obtains its lock."""


class InvitationLinksDisabledError(Exception):
    """Keep existing management available when no client landing URL is configured."""


@dataclass(frozen=True)
class InvitationActor:
    """Carry current community facts, not authority claimed by the client or JWT."""

    is_owner: bool
    is_administrator: bool
    can_create_invites: bool

    @property
    def manages_all(self) -> bool:
        """Owners and administrators may manage other members' invitations."""
        return self.is_owner or self.is_administrator


@dataclass(frozen=True)
class InvitationDetails:
    """Expose management metadata without a token or even its database lookup hash."""

    id: UUID
    server_id: UUID
    created_by_user_id: UUID
    created_at: datetime
    expires_at: datetime | None
    max_uses: int | None
    use_count: int
    revoked_at: datetime | None

    def is_active(self, at: datetime) -> bool:
        """Use an exclusive expiry boundary, shared with future redemption policy.

        At the exact deadline the link is expired. A null limit or deadline is
        unlimited, never zero. Redemption must evaluate this after taking the
        server and invitation locks, then consume a use in the membership transaction.
        """
        return (
            self.revoked_at is None
            and (self.expires_at is None or at < self.expires_at)
            and (self.max_uses is None or self.use_count < self.max_uses)
        )


@dataclass(frozen=True)
class CreatedInvitation:
    """Return the only usable link after commit; exclude it from debug representations."""

    invitation: InvitationDetails
    invite_url: str = field(repr=False)


@dataclass(frozen=True)
class InvitationPage:
    """Return a bounded metadata page; its cursor identifies a position, not authority."""

    invitations: list[InvitationDetails]
    next_cursor: UUID | None


@dataclass(frozen=True)
class InvitationJoin:
    """Identify the current membership and whether this request created it."""

    server_id: UUID
    membership_id: UUID
    joined: bool


class InvitationRepository(Protocol):
    """Describe the persistence boundary needed by invitation management.

    All calls use one operation-scoped transaction. Mutations lock the server
    before an invitation and re-read membership after obtaining that lock.
    Commit must finish before success; request cleanup rolls back every unfinished
    operation. Authorization policy stays in the service, not this adapter.
    """

    async def lock_server(self, server_id: UUID) -> bool: ...

    async def find_by_token_hash(self, token_hash: bytes) -> InvitationDetails | None: ...

    async def active_ban_exists(self, server_id: UUID, user_id: UUID) -> bool: ...

    async def find_membership(self, server_id: UUID, user_id: UUID) -> UUID | None: ...

    async def create_membership(self, server_id: UUID, user_id: UUID) -> UUID: ...

    async def consume_use(self, invitation_id: UUID) -> None: ...

    async def record_join_event(
        self, server_id: UUID, user_id: UUID, membership_id: UUID, changed_at: datetime
    ) -> None: ...

    async def find_actor(self, server_id: UUID, user_id: UUID) -> InvitationActor | None: ...

    async def find_invitation(
        self, server_id: UUID, invitation_id: UUID, *, lock: bool = False
    ) -> InvitationDetails | None: ...

    async def insert(
        self,
        *,
        server_id: UUID,
        user_id: UUID,
        token_hash: bytes,
        created_at: datetime,
        expires_at: datetime | None,
        max_uses: int | None,
    ) -> InvitationDetails: ...

    async def list_active(
        self,
        *,
        server_id: UUID,
        creator_id: UUID | None,
        at: datetime,
        limit: int,
        after: InvitationDetails | None,
    ) -> list[InvitationDetails]: ...

    async def revoke(self, invitation_id: UUID, revoked_at: datetime) -> None: ...

    async def commit(self) -> None: ...


class InvitationService:
    """Coordinate authorization, one-time link delivery, and committed revocation.

    The clock is controllable because exact expiry is a business rule. Ordinary
    token entropy and UUID creation have no injected factories: tests can check
    their observable properties. The landing URL is trusted configuration, never
    a client-supplied Host/forwarded header or a requested redirect destination.
    """

    def __init__(
        self,
        repository: InvitationRepository,
        landing_url: str | None,
        *,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self._repository = repository
        self._landing_url = landing_url
        self._clock = clock or (lambda: datetime.now(UTC))

    async def redeem(self, user_id: UUID, token: str) -> InvitationJoin:
        """Join under the same lock order as revocation, bans, and other joins.

        A lookup by hash identifies the server before its row can be locked. The
        invitation is read again after locking server then invitation; only that
        second read decides eligibility. A current ban wins over an old membership.
        Returning an existing membership changes no use count or event state.
        New membership, default role, use count, and event intent commit together.
        """
        raw_token = self._decode_token(token)
        candidate = await self._repository.find_by_token_hash(hashlib.sha256(raw_token).digest())
        if candidate is None:
            raise InvitationUnavailableError
        await self._lock_server(candidate.server_id)
        invitation = await self._repository.find_invitation(
            candidate.server_id, candidate.id, lock=True
        )
        if invitation is None or not invitation.is_active(self._clock()):
            raise InvitationUnavailableError
        if await self._repository.active_ban_exists(candidate.server_id, user_id):
            raise InvitationUnavailableError
        membership_id = await self._repository.find_membership(candidate.server_id, user_id)
        if membership_id is not None:
            await self._repository.commit()
            return InvitationJoin(candidate.server_id, membership_id, False)
        membership_id = await self._repository.create_membership(candidate.server_id, user_id)
        await self._repository.consume_use(invitation.id)
        await self._repository.record_join_event(
            candidate.server_id, user_id, membership_id, self._clock()
        )
        await self._repository.commit()
        log_action(
            "Member joined",
            server_id=candidate.server_id,
            membership_id=membership_id,
            user_id=user_id,
            invitation_id=invitation.id,
        )
        return InvitationJoin(candidate.server_id, membership_id, True)

    @staticmethod
    def _decode_token(token: str) -> bytes:
        """Reject noncanonical bearers before lookup without echoing the secret."""
        if len(token) != 43 or re.fullmatch(r"[A-Za-z0-9_-]{43}", token) is None:
            raise InvitationUnavailableError
        try:
            raw = base64.b64decode(token + "=", altchars=b"-_", validate=True)
        except (binascii.Error, ValueError):
            raise InvitationUnavailableError from None
        if len(raw) != 32 or base64.urlsafe_b64encode(raw).rstrip(b"=").decode() != token:
            raise InvitationUnavailableError
        return raw

    async def create(
        self,
        server_id: UUID,
        user_id: UUID,
        *,
        expires_at: datetime | None,
        max_uses: int | None,
    ) -> CreatedInvitation:
        """Authorize under the server lock and reveal a new bearer only after commit.

        SHA-256 is appropriate for uniformly random 256-bit input, unlike a human
        password. Hash-only storage cannot replay a lost creation response; retrying
        creates another invitation. The fragment keeps the secret out of the initial
        frontend HTTP request, but the client must still avoid logging or leaking it.
        """
        await self._lock_server(server_id)
        await self._authorize(server_id, user_id)
        if self._landing_url is None:
            raise InvitationLinksDisabledError
        created_at = self._clock()
        if expires_at is not None and expires_at <= created_at:
            raise InvalidInvitationExpiryError
        raw_token = secrets.token_bytes(32)
        token = base64.urlsafe_b64encode(raw_token).rstrip(b"=").decode("ascii")
        invitation = await self._repository.insert(
            server_id=server_id,
            user_id=user_id,
            token_hash=hashlib.sha256(raw_token).digest(),
            created_at=created_at,
            expires_at=expires_at,
            max_uses=max_uses,
        )
        await self._repository.commit()
        log_action(
            "Invitation created",
            server_id=server_id,
            invitation_id=invitation.id,
            actor_user_id=user_id,
        )
        return CreatedInvitation(invitation, f"{self._landing_url}#token={token}")

    async def list_active(
        self,
        server_id: UUID,
        user_id: UUID,
        *,
        limit: int,
        cursor: UUID | None,
    ) -> InvitationPage:
        """Reauthorize each page and return only active, manageable metadata.

        A cursor may reference an invitation that has since expired or been revoked:
        it is an immutable (created_at, id) position, not a cached permission. Pages
        reflect separate current reads, not a frozen snapshot. Reads do not take the
        mutation lock or promise to retract a response already authorized in flight.
        """
        actor = await self._authorize(server_id, user_id)
        after = None
        if cursor is not None:
            after = await self._repository.find_invitation(server_id, cursor)
            self._require_manageable(after, actor, user_id)
        rows = await self._repository.list_active(
            server_id=server_id,
            creator_id=None if actor.manages_all else user_id,
            at=self._clock(),
            limit=limit + 1,
            after=after,
        )
        page = rows[:limit]
        return InvitationPage(page, page[-1].id if len(rows) > limit else None)

    async def revoke(self, server_id: UUID, user_id: UUID, invitation_id: UUID) -> None:
        """Serialize with redemption and preserve repeated authorized revocations.

        Lock order is server then invitation. A join committed before our turn is
        retained; later redemption must see revoked_at under the same locks. No event
        or cache is needed for this local database decision. Clamping to created_at
        preserves the schema invariant if the wall clock moves backwards.
        """
        await self._lock_server(server_id)
        actor = await self._authorize(server_id, user_id)
        invitation = await self._repository.find_invitation(server_id, invitation_id, lock=True)
        self._require_manageable(invitation, actor, user_id)
        assert invitation is not None
        revoking = invitation.revoked_at is None
        if revoking:
            await self._repository.revoke(invitation.id, max(self._clock(), invitation.created_at))
        await self._repository.commit()
        if revoking:
            log_action(
                "Invitation revoked",
                server_id=server_id,
                invitation_id=invitation.id,
                actor_user_id=user_id,
            )

    async def _lock_server(self, server_id: UUID) -> None:
        """Acquire the community mutation fence before reading mutable authority."""
        if not await self._repository.lock_server(server_id):
            raise InvitationUnavailableError

    async def _authorize(self, server_id: UUID, user_id: UUID) -> InvitationActor:
        """Require current membership plus ownership, administrator, or create_invites.

        The creator ID and global staff flag are never substitutes for current
        community authority. Former owners retain only the authority granted by
        their current membership; departed creators have no management access.
        """
        actor = await self._repository.find_actor(server_id, user_id)
        if actor is None or not (actor.manages_all or actor.can_create_invites):
            raise InvitationUnavailableError
        return actor

    @staticmethod
    def _require_manageable(
        invitation: InvitationDetails | None,
        actor: InvitationActor,
        user_id: UUID,
    ) -> None:
        """Allow ordinary inviters to manage their own rows and conceal every other row."""
        if invitation is None or (
            not actor.manages_all and invitation.created_by_user_id != user_id
        ):
            raise InvitationUnavailableError
