"""Publish committed community events and record deletion receipts.

The HTTP request commits authoritative state and an outbox row together. This
worker sends stable events later, so a broker outage cannot undo an accepted
join, moderation change, settings save, or deletion. Broker confirmation can precede
the database progress update; consumers must handle a repeated event ID and requery Servers for
current authority after permission invalidation.
"""

import asyncio
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Literal, Protocol
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict
from sqlalchemy import func, select

from app.db.outbox_wake import wait_for_outbox_work
from app.db.session import SessionFactory
from app.modules.community.live_events import LIVE_DISPATCH_EVENT
from app.modules.community.models import CommunityOutbox
from app.modules.community.moderation_audit_repository import (
    record_moderator_message_deletion,
)
from app.modules.community.repository import record_purge_acknowledgement
from app.modules.community.server_deletion_repository import (
    record_server_purge_acknowledgement,
)

logger = logging.getLogger(__name__)
DELETION_EVENT = "servers.channel_deleted.v1"
SERVER_DELETION_EVENT = "servers.server_deleted.v1"
MEMBERSHIP_EVENT = "servers.membership_changed.v1"
ACCESS_EVENT = "servers.access_changed.v1"
PERMISSIONS_EVENT = "servers.permissions_changed.v1"
SETTINGS_EVENT = "servers.settings_changed.v1"
HISTORY_ACK = "communications.channel_history_deleted.v1"
STATE_ACK = "notifications.channel_state_deleted.v1"
SERVER_HISTORY_ACK = "communications.server_history_deleted.v1"
SERVER_STATE_ACK = "notifications.server_state_deleted.v1"
MODERATOR_MESSAGE_DELETED = "communications.message_deleted_by_moderator.v1"
_MINIMUM_IDLE_SECONDS = 0.25
_EVENT_TIMESTAMP_KEYS = {
    DELETION_EVENT: "requested_at",
    SERVER_DELETION_EVENT: "requested_at",
    MEMBERSHIP_EVENT: "changed_at",
    ACCESS_EVENT: "acted_at",
    PERMISSIONS_EVENT: "changed_at",
    SETTINGS_EVENT: None,
    LIVE_DISPATCH_EVENT: None,
}


class CommunityEventPublisher(Protocol):
    """Publish one persistent event and return only after broker confirmation."""

    async def publish(
        self, event_id: UUID, occurred_at: datetime, event_type: str, body: bytes
    ) -> None: ...


class CommunityOutboxPublisherWorker:
    """Claim due event rows with a lock held through each bounded broker call.

    ``SKIP LOCKED`` lets another Servers process work without publishing the same
    row concurrently. A rollback after a crash releases the row for retry. No retry
    is terminal: an inaccessible broker must leave accepted community work visible.
    """

    def __init__(
        self,
        session_factory: SessionFactory,
        publisher: CommunityEventPublisher,
        poll_seconds: float,
        wake: asyncio.Event | None = None,
    ) -> None:
        self._session_factory = session_factory
        self._publisher = publisher
        self._poll_seconds = poll_seconds
        self._wake = wake
        self._stopped = asyncio.Event()

    async def run(self) -> None:
        """Publish until shutdown, sleeping while there is nothing due.

        A committed outbox insert wakes the loop through the listening connection.
        With nothing due it sleeps until that signal, until the earliest pending
        row becomes available, or for the configured interval, which is now only
        a safety sweep for a missed notification. Failures are logged without
        losing the persisted work.
        """
        while not self._stopped.is_set():
            try:
                processed = await self.run_once()
            except Exception:
                logger.exception("Community outbox poll failed")
                processed = False
            if not processed:
                await wait_for_outbox_work(self._stopped, self._wake, await self._idle_timeout())

    async def _idle_timeout(self) -> float:
        """Sleep no longer than the safety sweep or the next row becoming available.

        Rows can become due without any insert: a failed publication is
        rescheduled, and some events are written for a future instant. Neither
        raises a notification, so the earliest pending ``available_at`` is read
        once on going idle, through the partial pending index. The short floor
        keeps a row that is due but locked by another process from turning this
        loop into a busy spin while that process finishes.
        """
        try:
            async with self._session_factory() as session:
                due = await session.scalar(
                    select(func.min(CommunityOutbox.available_at)).where(
                        CommunityOutbox.event_type.in_(tuple(_EVENT_TIMESTAMP_KEYS)),
                        CommunityOutbox.published_at.is_(None),
                        CommunityOutbox.failed_at.is_(None),
                    )
                )
        except Exception:
            return self._poll_seconds
        if due is None:
            return self._poll_seconds
        remaining = (due - datetime.now(UTC)).total_seconds()
        return min(self._poll_seconds, max(remaining, _MINIMUM_IDLE_SECONDS))

    def stop(self) -> None:
        """Wake the idle poll so application shutdown can await the worker."""
        self._stopped.set()

    async def run_once(self) -> bool:
        """Publish at most one due row and record only the broker's confirmed outcome."""
        async with self._session_factory() as session, session.begin():
            now = datetime.now(UTC)
            row = await session.scalar(
                select(CommunityOutbox)
                .where(
                    CommunityOutbox.event_type.in_(tuple(_EVENT_TIMESTAMP_KEYS)),
                    CommunityOutbox.published_at.is_(None),
                    CommunityOutbox.failed_at.is_(None),
                    CommunityOutbox.available_at <= now,
                )
                .order_by(CommunityOutbox.available_at, CommunityOutbox.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            if row is None:
                return False
            row.attempt_count += 1
            payload = _canonical_payload(row.event_type, dict(row.payload))
            body = json.dumps(
                {
                    "id": str(row.id),
                    "type": row.event_type,
                    "occurred_at": row.created_at.astimezone(UTC)
                    .isoformat()
                    .replace("+00:00", "Z"),
                    "payload": payload,
                }
            ).encode("utf-8")
            try:
                await self._publisher.publish(row.id, row.created_at, row.event_type, body)
            except Exception:
                row.available_at = datetime.now(UTC) + timedelta(
                    seconds=min(60, 2 ** min(row.attempt_count, 6))
                )
                row.last_error_code = "rabbitmq_unavailable"
                logger.warning("Community event publication remains pending for event %s", row.id)
            else:
                row.published_at = datetime.now(UTC)
                row.last_error_code = None
                logger.debug(
                    "Community event publication confirmed event_id=%s type=%s attempt=%s",
                    row.id,
                    row.event_type,
                    row.attempt_count,
                )
            return True


def _canonical_payload(event_type: str, payload: dict[str, object]) -> dict[str, object]:
    """Normalize contract timestamps while preserving the committed payload.

    The database stores aware ISO strings, but the shared event wire requires UTC
    ``Z`` timestamps. Permission invalidation has both change and optional expiry
    times; a null expiry on manual revoke must remain null rather than gain a lease.
    Settings invalidations have only server/revision fields: their timestamp is
    the envelope's persisted row creation time, never a fabricated payload field.
    """
    timestamp_key = _EVENT_TIMESTAMP_KEYS[event_type]
    keys = [timestamp_key] if timestamp_key is not None else []
    if event_type == PERMISSIONS_EVENT:
        keys.append("effective_until")
    for key in keys:
        value = payload.get(key)
        if value is None:
            continue
        event_time = datetime.fromisoformat(str(value))
        payload[key] = event_time.astimezone(UTC).isoformat().replace("+00:00", "Z")
    return payload


class HistoryDeletedPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")
    server_id: UUID
    channel_id: UUID
    deletion_event_id: UUID
    purged_at: AwareDatetime


class StateDeletedPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")
    server_id: UUID
    channel_id: UUID
    source_event_id: UUID
    completed_at: AwareDatetime


class HistoryDeletedEnvelope(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: UUID
    type: Literal["communications.channel_history_deleted.v1"]
    occurred_at: AwareDatetime
    payload: HistoryDeletedPayload


class StateDeletedEnvelope(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: UUID
    type: Literal["notifications.channel_state_deleted.v1"]
    occurred_at: AwareDatetime
    payload: StateDeletedPayload


class ServerHistoryDeletedPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")
    server_id: UUID
    deletion_event_id: UUID
    purged_at: AwareDatetime


class ServerStateDeletedPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")
    server_id: UUID
    source_event_id: UUID
    completed_at: AwareDatetime


class ServerHistoryDeletedEnvelope(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: UUID
    type: Literal["communications.server_history_deleted.v1"]
    occurred_at: AwareDatetime
    payload: ServerHistoryDeletedPayload


class ServerStateDeletedEnvelope(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: UUID
    type: Literal["notifications.server_state_deleted.v1"]
    occurred_at: AwareDatetime
    payload: ServerStateDeletedPayload


class ModeratorMessageDeletedPayload(BaseModel):
    """Carry only stable references from one committed foreign-message deletion."""

    model_config = ConfigDict(extra="forbid")
    server_id: UUID
    channel_id: UUID
    message_id: UUID
    actor_user_id: UUID
    target_user_id: UUID
    deleted_at: AwareDatetime


class ModeratorMessageDeletedEnvelope(BaseModel):
    """Require the exact versioned Communications moderation event."""

    model_config = ConfigDict(extra="forbid")
    id: UUID
    type: Literal["communications.message_deleted_by_moderator.v1"]
    occurred_at: AwareDatetime
    payload: ModeratorMessageDeletedPayload


class InboundCommunityEventHandler:
    """Accept exact deletion receipts and moderation audit events.

    Receipts correlate to committed Servers events. Moderator message-deletion events
    are strict, content-free, and idempotent by their Communications outbox identity.
    Each database transaction commits before RabbitMQ acknowledgement.
    """

    def __init__(self, session_factory: SessionFactory) -> None:
        self._session_factory = session_factory

    async def handle(self, routing_key: str, body: bytes) -> None:
        """Validate transport fields before changing the tombstone transactionally."""
        if routing_key == HISTORY_ACK:
            event = HistoryDeletedEnvelope.model_validate_json(body)
            await self._record_channel(event.payload, "communications")
        elif routing_key == STATE_ACK:
            event = StateDeletedEnvelope.model_validate_json(body)
            await self._record_channel(event.payload, "notifications")
        elif routing_key == SERVER_HISTORY_ACK:
            event = ServerHistoryDeletedEnvelope.model_validate_json(body)
            await self._record_server(
                event.payload.server_id,
                event.payload.deletion_event_id,
                "communications",
            )
        elif routing_key == SERVER_STATE_ACK:
            event = ServerStateDeletedEnvelope.model_validate_json(body)
            await self._record_server(
                event.payload.server_id,
                event.payload.source_event_id,
                "notifications",
            )
        elif routing_key == MODERATOR_MESSAGE_DELETED:
            event = ModeratorMessageDeletedEnvelope.model_validate_json(body)
            if event.occurred_at != event.payload.deleted_at:
                raise ValueError("Moderator deletion envelope time does not match payload")
            await self._record_message_deletion(event)
        else:
            raise ValueError("Unexpected inbound community routing key")

    async def _record_channel(
        self, payload: HistoryDeletedPayload | StateDeletedPayload, service: str
    ) -> None:
        """Commit one owner-specific channel receipt before transport acknowledgement."""
        source_id = (
            payload.deletion_event_id
            if isinstance(payload, HistoryDeletedPayload)
            else payload.source_event_id
        )
        async with self._session_factory() as session, session.begin():
            await record_purge_acknowledgement(
                session, payload.channel_id, payload.server_id, source_id, service
            )

    async def _record_server(self, server_id: UUID, deletion_event_id: UUID, service: str) -> None:
        """Commit one owner-specific server receipt before transport acknowledgement."""
        async with self._session_factory() as session, session.begin():
            await record_server_purge_acknowledgement(
                session, server_id, deletion_event_id, service
            )

    async def _record_message_deletion(self, event: ModeratorMessageDeletedEnvelope) -> None:
        """Commit a new audit row or one exact duplicate before broker ACK."""
        payload = event.payload
        async with self._session_factory() as session, session.begin():
            await record_moderator_message_deletion(
                session,
                source_event_id=event.id,
                server_id=payload.server_id,
                channel_id=payload.channel_id,
                message_id=payload.message_id,
                actor_user_id=payload.actor_user_id,
                target_user_id=payload.target_user_id,
                occurred_at=payload.deleted_at,
            )


# Kept as an internal import alias for existing receipt-focused tests and callers.
DeletionAcknowledgementHandler = InboundCommunityEventHandler
