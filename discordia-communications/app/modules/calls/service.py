"""Own the private-call state machine independently of MongoDB and WebSockets.

DM membership and Users' directed contact decision authorize admission. A socket's
current identity is checked again after those awaits so logout cannot revive it.
Shared compare-and-set writes settle device and process races; RabbitMQ is not the
authority. Existing calls can always be ended during a contact-provider outage.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Protocol
from uuid import UUID, uuid4

from app.modules.calls.schemas import CallAction, CallRecord, CallStart, EndReason
from app.modules.messages.direct_service import DirectService

RING_SECONDS = 30
LEASE_SECONDS = 15
RETAIN_HOURS = 24
logger = logging.getLogger(__name__)


class CallError(Exception):
    """Carry only stable, neutral public errors across the socket boundary."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class CallActor:
    """Bind trusted user identity to a socket and its current revocation fence.

    ``is_current`` reads the existing connection manager, not a client claim. It
    protects admission after external authorization awaits; transport cleanup also
    ends any write that completes concurrently with disconnect or revocation.
    """

    user: UUID
    endpoint: UUID
    is_current: Callable[[], bool]

    def check(self) -> None:
        """Recheck the process revocation fence after asynchronous authorization.

        A late allowed decision must not restore an endpoint that logout already
        fenced. Mask the lost endpoint like another unavailable private target.
        """
        if not self.is_current():
            raise CallError("not_found")


class CallStore(Protocol):
    """Expose atomic ownership, conditional transitions and bounded expiry scans."""

    async def get(self, call_id: UUID, user: UUID) -> CallRecord | None: ...
    async def active(self, user: UUID) -> CallRecord | None: ...
    async def attempt(self, user: UUID, request: UUID) -> CallRecord | None: ...
    async def create(self, record: CallRecord) -> CallRecord: ...
    async def change(
        self, record: CallRecord, changes: dict, now: datetime, *, expired: bool = False
    ) -> CallRecord | None: ...
    async def renew(self, call_id: UUID, endpoint: UUID, now: datetime) -> None: ...
    async def due(self, now: datetime) -> list[CallRecord]: ...


class PrivateCalls:
    """Reserve two DM participants and enforce a single monotonic call lifecycle.

    A thirty-second ring deadline is fixed. Independent fifteen-second endpoint
    leases bound crash cleanup; renewing one endpoint cannot keep a dead peer alive.
    The clock is a business boundary because accept-versus-expiry must be testable.
    No state transition claims that peer media has physically stopped.
    """

    def __init__(
        self,
        store: CallStore,
        direct: DirectService,
        *,
        clock: Callable = lambda: datetime.now(UTC),
    ) -> None:
        self.store = store
        self.direct = direct
        self.clock = clock

    def now(self) -> datetime:
        value = self.clock()
        return value.replace(microsecond=value.microsecond // 1000 * 1000)

    async def current(self, user: UUID, call_id: UUID | None = None) -> CallRecord | None:
        """Read authorized current state; never grant permission from a broker hint."""
        record = await self.store.get(call_id, user) if call_id else await self.store.active(user)
        if record is None:
            if call_id is not None:
                raise CallError("not_found")
            return None
        await self.direct.require_participant(user, record.conversation_id)
        return await self.expire(record)

    async def start(self, actor: CallActor, command: CallStart) -> CallRecord:
        """Recover a retained attempt before checking new-contact policy.

        Reusing a request ID with another conversation conflicts. A matching retry
        returns its current state and never transfers endpoint ownership or restarts
        an ended call. New attempts need the existing immutable DM pair and a fresh
        allowed Users decision before the database reserves both participants.
        """
        previous = await self.store.attempt(actor.user, command.request_id)
        if previous is not None:
            if previous.conversation_id != command.conversation_id:
                raise CallError("conflict")
            return await self.current(actor.user, previous.id)
        conversation = await self.direct.require_participant(actor.user, command.conversation_id)
        recipient = next(user for user in conversation.participants if user != actor.user)
        if not await self.direct.users.allows_contact(actor.user, recipient):
            raise CallError("not_found")
        for user in conversation.participants:
            existing = await self.store.active(user)
            if existing is not None:
                await self.expire(existing)
        actor.check()
        now = self.now()
        record = await self.store.create(
            CallRecord(
                id=uuid4(),
                conversation_id=conversation.id,
                request_id=command.request_id,
                caller_id=actor.user,
                callee_id=recipient,
                participants=(actor.user, recipient),
                caller_endpoint=actor.endpoint,
                created_at=now,
                ring_deadline=now + timedelta(seconds=RING_SECONDS),
                caller_expires_at=now + timedelta(seconds=LEASE_SECONDS),
                expires_at=now + timedelta(seconds=LEASE_SECONDS),
            )
        )
        logger.info("Private call %s ringing in conversation %s", record.id, conversation.id)
        return record

    async def act(self, actor: CallActor, command: CallAction) -> CallRecord:
        """Apply a permitted transition once; a racing terminal result wins forever."""
        record = await self.current(actor.user, command.call_id)
        actor.check()
        if record.state == "ended":
            return record
        if command.type == "call.accept.v1":
            return await self._accept(actor, record)
        if command.type == "call.reject.v1":
            if actor.user != record.callee_id or record.state != "ringing":
                raise CallError("conflict")
            return await self.finish(record, "rejected")
        if not record.owns(actor.user, actor.endpoint):
            raise CallError("conflict")
        result = await self.finish(record, "cancelled" if record.state == "ringing" else "hung_up")
        # Acceptance can win the ringing revision; the caller still requested an end.
        return await self.finish(result, "hung_up") if result.state == "active" else result

    async def _accept(self, actor: CallActor, record: CallRecord) -> CallRecord:
        """Select the first answering socket after a fresh original-direction check.

        A block introduced while ringing can prevent acceptance. It never tears down
        an already active call. Two answering devices race on the same revision;
        the loser sees a conflict and must release any local media preparation.
        """
        if actor.user != record.callee_id:
            raise CallError("conflict")
        if record.state == "active":
            if record.callee_endpoint != actor.endpoint:
                raise CallError("conflict")
            return record
        if not await self.direct.users.allows_contact(record.caller_id, record.callee_id):
            raise CallError("not_found")
        actor.check()
        updated = await self.store.change(
            record,
            {
                "state": "active",
                "callee_endpoint": actor.endpoint,
                "callee_expires_at": self.now() + timedelta(seconds=LEASE_SECONDS),
            },
            self.now(),
        )
        if updated is not None:
            logger.info("Private call %s accepted", record.id)
            return updated
        current = await self.current(actor.user, record.id)
        if current.state == "active" and current.callee_endpoint != actor.endpoint:
            raise CallError("conflict")
        return current

    async def finish(self, record: CallRecord, reason: EndReason) -> CallRecord:
        """End only the observed revision; re-read a concurrent winner instead.

        A reject that loses to acceptance must not silently hang up the accepted
        call. The client receives the winner and can issue a separate end command.
        """
        now = self.now()
        updated = await self.store.change(record, self._ending(reason, now), now)
        if updated is not None:
            logger.info("Private call %s ended (%s)", record.id, reason)
            return updated
        return await self.expire(await self.store.get(record.id, record.caller_id))

    @staticmethod
    def _ending(reason: EndReason, now: datetime) -> dict:
        return {
            "state": "ended",
            "reason": reason,
            "ended_at": now,
            "purge_at": now + timedelta(hours=RETAIN_HOURS),
        }

    async def expire(self, record: CallRecord) -> CallRecord:
        """Enforce business deadlines on reads/writes, independently of TTL cleanup.

        TTL only removes old terminal records. A conditional expiry write cannot
        overtake a heartbeat that renewed the earliest lease in the meantime.
        """
        now = self.now()
        if record.state == "ended" or record.expires_at > now:
            return record
        reason = (
            "no_answer"
            if (record.state == "ringing" and record.ring_deadline <= record.expires_at)
            else "disconnected"
        )
        updated = await self.store.change(record, self._ending(reason, now), now, expired=True)
        if updated is not None:
            logger.info("Private call %s expired (%s)", record.id, reason)
        return updated or await self.store.get(record.id, record.caller_id)

    async def signal(self, actor: CallActor, call_id: UUID) -> CallRecord:
        """Allow negotiation only between the two selected, still-admitted endpoints."""
        record = await self.current(actor.user, call_id)
        actor.check()
        if record.state != "active" or not record.owns(actor.user, actor.endpoint):
            raise CallError("conflict")
        return record

    async def disconnect(
        self, actor: CallActor, reason: EndReason = "disconnected"
    ) -> CallRecord | None:
        """End only this socket's call, even when contact authorization is unavailable."""
        record = await self.store.active(actor.user)
        if record is not None and record.owns(actor.user, actor.endpoint):
            result = await self.finish(record, reason)
            return await self.finish(result, reason) if result.state == "active" else result
        return None

    async def renew(self, actor: CallActor) -> None:
        """Refresh only a current selected endpoint; never resurrect an expired call."""
        actor.check()
        record = await self.store.active(actor.user)
        if record is not None and record.owns(actor.user, actor.endpoint):
            actor.check()
            await self.store.renew(record.id, actor.endpoint, self.now())

    async def expire_due(self) -> list[CallRecord]:
        """Bound each process pass; simultaneous workers share conditional writes."""
        return [await self.expire(record) for record in await self.store.due(self.now())]
