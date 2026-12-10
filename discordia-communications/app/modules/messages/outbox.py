"""Transactional outbox processor for publishing persisted channel and direct-message facts.

Writers insert outbox rows in the same MongoDB transaction as the fact they
describe; this worker later leases and publishes them to ``discordia.events``.
Publication is at least once, so consumers must tolerate redelivery of the same
stable event ID.
"""

from __future__ import annotations

import asyncio
import logging
import time
from contextlib import suppress
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from pymongo import ReturnDocument
from pymongo.asynchronous.database import AsyncDatabase

from app.modules.messages.documents import (
    MessageOutboxDocument,
    published_purge_after,
    require_standard_uuid,
)

if TYPE_CHECKING:
    from app.integrations.rabbitmq import EventPublisher
from app.modules.messages.schemas import (
    ChannelHistoryDeletedNotificationPayload,
    DirectMessageCreatedNotificationPayload,
    EventEnvelope,
    MessageCreatedNotificationPayload,
    MessageMentionsCreatedNotificationPayload,
    ModeratorMessageDeletedNotificationPayload,
    PrivateCallRingEndedNotificationPayload,
    PrivateCallRingingNotificationPayload,
    PrivateCallRingNotificationPayload,
    ServerHistoryDeletedNotificationPayload,
)

logger = logging.getLogger(__name__)
DURABLE_RETRY_EVENT_TYPES = frozenset(
    {
        "communications.channel_history_deleted.v1",
        "communications.server_history_deleted.v1",
        "communications.message_deleted_by_moderator.v1",
        "communications.message_mentions_created.v1",
        "communications.direct_message_created.v1",
        "communications.private_call_ringing.v1",
        "communications.private_call_ring_ended.v1",
    }
)
# Push-producing events are published with mandatory routing: if Notifications'
# durable queue is not bound yet, RabbitMQ returns the event and the row stays
# pending (durable retry above) instead of being silently dropped by the exchange.
# Notifications discards push work older than ten minutes, so a late publication
# after an outage cannot produce a stale OS notification. A ringing event is
# discarded even sooner, at its ring deadline; its ring-ended event must still
# arrive so a device that did ring stops, hence both are retried durably.
MANDATORY_EVENT_TYPES = frozenset(
    {
        "communications.message_mentions_created.v1",
        "communications.direct_message_created.v1",
        "communications.private_call_ringing.v1",
        "communications.private_call_ring_ended.v1",
    }
)
PRIVATE_CALL_PAYLOADS: dict[str, type[PrivateCallRingNotificationPayload]] = {
    "communications.private_call_ringing.v1": PrivateCallRingingNotificationPayload,
    "communications.private_call_ring_ended.v1": PrivateCallRingEndedNotificationPayload,
}


def _notification_payload(
    event_type: str, payload: dict[str, Any]
) -> (
    MessageCreatedNotificationPayload
    | MessageMentionsCreatedNotificationPayload
    | ModeratorMessageDeletedNotificationPayload
    | ChannelHistoryDeletedNotificationPayload
    | ServerHistoryDeletedNotificationPayload
    | DirectMessageCreatedNotificationPayload
    | PrivateCallRingNotificationPayload
):
    """Validate the payload variant selected by the persisted event discriminator."""
    if event_type == "communications.message_created.v1":
        return MessageCreatedNotificationPayload(
            server_id=require_standard_uuid(payload["server_id"], field="server_id"),
            channel_id=require_standard_uuid(payload["channel_id"], field="channel_id"),
            message_id=require_standard_uuid(payload["message_id"], field="message_id"),
            author_id=require_standard_uuid(payload["author_id"], field="author_id"),
            sequence=str(payload["sequence"]),
            created_at=payload["created_at"],
        )
    if event_type == "communications.message_mentions_created.v1":
        return MessageMentionsCreatedNotificationPayload(
            server_id=require_standard_uuid(payload["server_id"], field="server_id"),
            channel_id=require_standard_uuid(payload["channel_id"], field="channel_id"),
            message_id=require_standard_uuid(payload["message_id"], field="message_id"),
            sequence=str(payload["sequence"]),
            recipients=[
                {
                    "user_id": require_standard_uuid(recipient["user_id"], field="user_id"),
                    "membership_id": require_standard_uuid(
                        recipient["membership_id"], field="membership_id"
                    ),
                }
                for recipient in payload["recipients"]
            ],
        )
    if event_type == "communications.channel_history_deleted.v1":
        return ChannelHistoryDeletedNotificationPayload(
            server_id=require_standard_uuid(payload["server_id"], field="server_id"),
            channel_id=require_standard_uuid(payload["channel_id"], field="channel_id"),
            deletion_event_id=require_standard_uuid(
                payload["deletion_event_id"], field="deletion_event_id"
            ),
            purged_at=payload["purged_at"],
        )
    if event_type == "communications.message_deleted_by_moderator.v1":
        return ModeratorMessageDeletedNotificationPayload(
            server_id=require_standard_uuid(payload["server_id"], field="server_id"),
            channel_id=require_standard_uuid(payload["channel_id"], field="channel_id"),
            message_id=require_standard_uuid(payload["message_id"], field="message_id"),
            actor_user_id=require_standard_uuid(payload["actor_user_id"], field="actor_user_id"),
            target_user_id=require_standard_uuid(payload["target_user_id"], field="target_user_id"),
            deleted_at=payload["deleted_at"],
        )
    if event_type == "communications.server_history_deleted.v1":
        return ServerHistoryDeletedNotificationPayload(
            server_id=require_standard_uuid(payload["server_id"], field="server_id"),
            deletion_event_id=require_standard_uuid(
                payload["deletion_event_id"], field="deletion_event_id"
            ),
            purged_at=payload["purged_at"],
        )
    if event_type == "communications.direct_message_created.v1":
        return _direct_message_payload(payload)
    if event_type in PRIVATE_CALL_PAYLOADS:
        return _private_call_payload(event_type, payload)
    raise ValueError(f"Unsupported outbox event type: {event_type}")


def _direct_message_payload(payload: dict[str, Any]) -> DirectMessageCreatedNotificationPayload:
    """Rebuild the private push fact from BSON, requiring standard UUID subtype 4.

    Only the six contract fields are read, so even a corrupt row holding extra
    private data could not leak it into the published event.
    """
    identifiers = ("conversation_id", "message_id", "author_id", "recipient_id")
    return DirectMessageCreatedNotificationPayload(
        **{name: require_standard_uuid(payload[name], field=name) for name in identifiers},
        sequence=payload["sequence"],
        created_at=payload["created_at"],
    )


def _private_call_payload(
    event_type: str, payload: dict[str, Any]
) -> PrivateCallRingNotificationPayload:
    """Rebuild a ringing fact from BSON, requiring standard UUID subtype 4.

    Only the fields of the selected contract model are read, so a corrupt row
    holding endpoint IDs or negotiation data could not leak them into the event.
    A missing field, an unknown outcome or equal participants raise and leave the
    row unpublished instead of emitting an event the consumer would dead-letter.
    """
    model = PRIVATE_CALL_PAYLOADS[event_type]
    identifiers = ("call_id", "conversation_id", "caller_id", "callee_id")
    return model(
        **{name: require_standard_uuid(payload[name], field=name) for name in identifiers},
        **{name: payload[name] for name in model.model_fields if name not in identifiers},
    )


def serialize_outbox_event(doc: MessageOutboxDocument) -> bytes:
    """Serialize a persisted outbox document into an approved notification EventEnvelope.

    Encodes sequences as decimal strings and formats timestamps to ISO-8601 with UTC Z.
    """
    event_id = require_standard_uuid(doc["_id"], field="_id")
    event_type = doc["event_type"]
    occurred_at = doc["created_at"]
    envelope = EventEnvelope(
        id=event_id,
        type=event_type,
        occurred_at=occurred_at,
        payload=_notification_payload(event_type, doc["payload"]),
    )
    return envelope.model_dump_json().encode("utf-8")


class OutboxProcessor:
    """Lease and publish pending outbox events with bounded retry backoff.

    A commit signal wakes the processor; polling remains only as a safety sweep.
    """

    def __init__(
        self,
        database: AsyncDatabase[dict[str, Any]],
        publisher: EventPublisher,
        *,
        events_exchange: str = "discordia.events",
        poll_interval_seconds: float = 1.0,
        lease_duration_seconds: float = 30.0,
        batch_size: int = 50,
        max_attempts: int = 5,
        wake: asyncio.Event | None = None,
    ) -> None:
        self._database = database
        self._publisher = publisher
        self._events_exchange = events_exchange
        self._poll_interval_seconds = poll_interval_seconds
        self._lease_duration_seconds = lease_duration_seconds
        self._batch_size = batch_size
        self._max_attempts = max_attempts
        self._wake = wake
        self._retry_at: float | None = None
        self._running = False
        self._task: asyncio.Task[None] | None = None

    async def process_one(self) -> bool:
        """Attempt to atomically lease and publish one pending outbox event.

        Returns True if an event was claimed and handled, or False if no pending events are due.
        """
        now = datetime.now(UTC)
        lease_id = uuid4()
        lease_until = now + timedelta(seconds=self._lease_duration_seconds)

        doc = await self._database.message_outbox.find_one_and_update(
            {
                "status": "pending",
                "available_at": {"$lte": now},
            },
            {
                "$set": {
                    "lease_id": lease_id,
                    "available_at": lease_until,
                },
                "$inc": {"attempt_count": 1},
            },
            return_document=ReturnDocument.AFTER,
        )

        if doc is None:
            return False

        outbox_id = doc["_id"]
        attempt_count = int(doc.get("attempt_count", 1))

        try:
            body = serialize_outbox_event(doc)
            routing_key = doc["event_type"]
            mandatory = routing_key in MANDATORY_EVENT_TYPES
            await asyncio.wait_for(
                self._publisher.publish(
                    self._events_exchange, routing_key, body, mandatory=mandatory
                ),
                timeout=self._lease_duration_seconds,
            )

            published_now = datetime.now(UTC)
            await self._database.message_outbox.update_one(
                {"_id": outbox_id, "lease_id": lease_id},
                {
                    "$set": {
                        "status": "published",
                        "published_at": published_now,
                        "failed_at": None,
                        "lease_id": None,
                        "last_error_code": None,
                        "purge_after": published_purge_after(published_now),
                    }
                },
            )
            logger.info("Outbox event %s published as %s", outbox_id, routing_key)
            return True
        except Exception as exc:
            error_code = exc.__class__.__name__[:64]
            logger.warning(
                "Failed to publish outbox event %s (attempt %d/%d, code %s)",
                outbox_id,
                attempt_count,
                self._max_attempts,
                error_code,
            )

            requires_durable_retry = doc.get("event_type") in DURABLE_RETRY_EVENT_TYPES
            is_permanent_corruption = isinstance(exc, (ValueError, TypeError, KeyError))

            if attempt_count >= self._max_attempts and (
                not requires_durable_retry or is_permanent_corruption
            ):
                failed_now = datetime.now(UTC)
                logger.error("Outbox event %s abandoned (attempt %s)", outbox_id, attempt_count)
                await self._database.message_outbox.update_one(
                    {"_id": outbox_id, "lease_id": lease_id},
                    {
                        "$set": {
                            "status": "failed",
                            "failed_at": failed_now,
                            "lease_id": None,
                            "last_error_code": error_code,
                            "purge_after": None,
                        }
                    },
                )
            else:
                backoff_exp = max(0, min(attempt_count - 1, 16))
                backoff_seconds = min(60.0, float(2**backoff_exp))
                retry_available_at = datetime.now(UTC) + timedelta(seconds=backoff_seconds)
                due = time.monotonic() + backoff_seconds
                self._retry_at = due if self._retry_at is None else min(self._retry_at, due)
                await self._database.message_outbox.update_one(
                    {"_id": outbox_id, "lease_id": lease_id},
                    {
                        "$set": {
                            "available_at": retry_available_at,
                            "lease_id": None,
                            "last_error_code": error_code,
                        }
                    },
                )
            return True

    async def process_batch(self, limit: int | None = None) -> int:
        """Process up to limit pending events.

        Returns the number of claimed and processed events.
        """
        count = 0
        max_items = limit or self._batch_size
        for _ in range(max_items):
            processed = await self.process_one()
            if not processed:
                break
            count += 1
        return count

    async def run_loop(self) -> None:
        """Publish pending events, sleeping until there may be more to do.

        Between batches the loop waits for the commit signal, for the earliest
        retry it scheduled itself, or for the configured interval. That interval
        is only a safety sweep: it recovers rows whose signal was missed, rows
        written by another process, and leases abandoned by a crash, so an idle
        process no longer queries the outbox every second.
        """
        while self._running:
            try:
                if self._retry_at is not None and self._retry_at <= time.monotonic():
                    self._retry_at = None
                processed_count = await self.process_batch()
                if processed_count == 0:
                    await self._idle()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.error("Unexpected error in outbox processor loop: %s", exc)
                await asyncio.sleep(self._poll_interval_seconds)

    async def _idle(self) -> None:
        """Wait for a wake signal, bounded by the next own retry and the sweep.

        Clearing the signal after the wait keeps one raised while the following
        batch runs, so a commit landing mid-batch is not lost before the next sleep.
        """
        timeout = self._poll_interval_seconds
        if self._retry_at is not None:
            timeout = min(timeout, max(self._retry_at - time.monotonic(), 0))
        if self._wake is None:
            await asyncio.sleep(timeout)
            return
        with suppress(TimeoutError):
            await asyncio.wait_for(self._wake.wait(), timeout=timeout)
        self._wake.clear()

    def start(self) -> asyncio.Task[None]:
        """Start the outbox background processing task."""
        self._running = True
        self._task = asyncio.create_task(self.run_loop())
        return self._task

    async def stop(self) -> None:
        """Stop and cancel the outbox background processing task."""
        self._running = False
        if self._task is not None:
            self._task.cancel()
            with suppress(asyncio.CancelledError):
                await self._task
            self._task = None
