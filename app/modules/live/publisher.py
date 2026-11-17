"""Publish committed live cues from the shared identity outbox.

Unlike the other identity events, a live cue has no durable consumer: it is
published without mandatory routing (no connected Communications process means
nobody to tell) and its row is deleted once RabbitMQ confirms it, so the outbox
does not accumulate one row per profile edit.
"""

import json
import logging
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta
from uuid import UUID

from sqlalchemy import func, or_, select

from app.modules.identity.models import IdentityOutbox
from app.modules.identity.sessions.publisher import SessionRevocationPublisherWorker
from app.modules.identity.sessions.publisher_repository import (
    SqlAlchemySessionRevocationPublicationTransaction,
)
from app.modules.live.events import LIVE_DISPATCH_EVENT

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 5
_RETRY_DELAYS_SECONDS = (1, 2, 4, 8, 16)
_AUDIENCE_KINDS = {"everyone", "staff", "users"}


@dataclass(frozen=True)
class SerializedLiveEvent:
    """The validated wire form; ``mandatory`` tells the adapter not to require a queue."""

    event_id: UUID
    event_type: str
    occurred_at: datetime
    body: bytes
    mandatory: bool = False


class _LivePublicationTransaction(SqlAlchemySessionRevocationPublicationTransaction):
    """Finish a live row by deleting it instead of retaining a published record."""

    def __init__(self, session, row: IdentityOutbox, claimed_at: datetime) -> None:
        super().__init__(row, claimed_at)
        self._session = session

    async def discard(self) -> None:
        await self._session.delete(self._row)

    async def mark_published(self) -> None:
        await self.discard()


class LivePublicationRepository:
    """Claim only live rows; the other publishers keep their own event types."""

    def __init__(self, session_factory) -> None:
        self._session_factory = session_factory

    @asynccontextmanager
    async def claim_next(self):
        """Yield the next due live row under ``FOR UPDATE SKIP LOCKED``."""
        async with self._session_factory() as session, session.begin():
            now = await session.scalar(select(func.clock_timestamp()))
            row = await session.scalar(
                select(IdentityOutbox)
                .where(
                    IdentityOutbox.event_type == LIVE_DISPATCH_EVENT,
                    IdentityOutbox.published_at.is_(None),
                    IdentityOutbox.failed_at.is_(None),
                    or_(IdentityOutbox.available_at <= now, IdentityOutbox.available_at.is_(None)),
                )
                .order_by(IdentityOutbox.available_at, IdentityOutbox.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            yield _LivePublicationTransaction(session, row, now) if row else None


class LiveDispatchPublisherWorker(SessionRevocationPublisherWorker):
    """Reuse the wake-driven lifecycle with a short-lived retry policy.

    A cue that cannot be published within a few attempts is dropped: by then it
    describes old news, and every client re-reads its state when it reconnects
    to the session socket anyway. Retrying forever would only replay stale cues
    after a long broker outage.
    """

    async def _process(self, transaction) -> None:
        publication = transaction.publication
        try:
            event = serialize_live_event(publication)
        except (KeyError, TypeError, ValueError):
            await transaction.discard()
            logger.error("Discarded an invalid live event event_id=%s", publication.event_id)
            return
        attempt = transaction.begin_attempt()
        try:
            await self._event_publisher.publish(event)
        except Exception as failure:
            if attempt >= MAX_ATTEMPTS:
                await transaction.discard()
            else:
                delay = timedelta(seconds=_RETRY_DELAYS_SECONDS[attempt - 1])
                await transaction.reschedule(delay, "rabbitmq_unavailable")
                self._remember_retry(delay)
            logger.warning(
                "Live event publication failed event_id=%s attempt=%s failure_type=%s",
                publication.event_id,
                attempt,
                type(failure).__name__,
            )
            return
        await transaction.mark_published()


def serialize_live_event(publication) -> SerializedLiveEvent:
    """Validate the routing fields this service is allowed to emit, then serialize.

    Users has no server scope, so only account-wide audiences are accepted; a
    row naming anything else is a programming error and must not reach the relay.
    """
    payload = publication.payload
    audience = payload["audience"]
    event = payload["event"]
    data = payload["data"]
    if (
        not isinstance(audience, dict)
        or audience.get("kind") not in _AUDIENCE_KINDS
        or not isinstance(event, str)
        or not event
        or not isinstance(data, dict)
    ):
        raise ValueError("invalid live event")
    if audience["kind"] == "users":
        user_ids = [str(UUID(str(user_id))) for user_id in audience["user_ids"]]
        if not user_ids:
            raise ValueError("invalid live event")
        audience = {"kind": "users", "user_ids": user_ids}
    else:
        audience = {"kind": audience["kind"]}
    body = json.dumps(
        {
            "id": str(publication.event_id),
            "type": LIVE_DISPATCH_EVENT,
            "occurred_at": publication.created_at.isoformat(),
            "payload": {"audience": audience, "event": event, "data": data},
        },
        separators=(",", ":"),
        sort_keys=True,
    ).encode()
    return SerializedLiveEvent(
        publication.event_id, LIVE_DISPATCH_EVENT, publication.created_at, body
    )
