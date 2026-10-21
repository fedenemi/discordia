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
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from typing import Literal, Protocol
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict
from sqlalchemy import select

from app.db.session import SessionFactory
from app.modules.community.models import CommunityOutbox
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
_EVENT_TIMESTAMP_KEYS = {
    DELETION_EVENT: "requested_at",
    SERVER_DELETION_EVENT: "requested_at",
    MEMBERSHIP_EVENT: "changed_at",
    ACCESS_EVENT: "acted_at",
    PERMISSIONS_EVENT: "changed_at",
    SETTINGS_EVENT: None,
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
    ) -> None:
        self._session_factory = session_factory
        self._publisher = publisher
        self._poll_seconds = poll_seconds
        self._stopped = asyncio.Event()

    async def run(self) -> None:
        """Poll until shutdown, logging failures without losing the persisted work."""
        while not self._stopped.is_set():
            try:
                processed = await self.run_once()
            except Exception:
                logger.exception("Community outbox poll failed")
                processed = False
            if not processed:
                with suppress(TimeoutError):
                    await asyncio.wait_for(self._stopped.wait(), timeout=self._poll_seconds)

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


class DeletionAcknowledgementHandler:
    """Accept only receipts for the exact committed channel or server deletion.

    A resource ID alone is insufficient: every receipt must correlate to the source
    event and owner-specific contract. Row locks make duplicate delivery harmless,
    including two Servers processes competing on the shared durable work queue.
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
        else:
            raise ValueError("Unexpected acknowledgement routing key")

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
