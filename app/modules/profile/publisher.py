"""Publish committed activity preference changes from the shared identity outbox.

The row lock spans the bounded broker attempt. A confirmation followed by a lost
commit can cause a duplicate; consumers reconcile from Users and compare versions.
"""

import json
import logging
from contextlib import asynccontextmanager
from datetime import timedelta
from uuid import UUID

from sqlalchemy import func, or_, select

from app.modules.identity.models import IdentityOutbox
from app.modules.identity.sessions.publisher import (
    SerializedSessionRevocationEvent,
    SessionRevocationPublisherWorker,
)
from app.modules.identity.sessions.publisher_repository import (
    SqlAlchemySessionRevocationPublicationTransaction,
)

EVENT_TYPE = "users.activity_preference_changed.v1"
logger = logging.getLogger(__name__)


class ActivityPreferencePublicationRepository:
    """Claim only preference events; other publishers retain their own event types."""

    def __init__(self, session_factory):
        self._session_factory = session_factory

    @asynccontextmanager
    async def claim_next(self):
        async with self._session_factory() as session, session.begin():
            now = await session.scalar(select(func.clock_timestamp()))
            row = await session.scalar(
                select(IdentityOutbox)
                .where(
                    IdentityOutbox.event_type == EVENT_TYPE,
                    IdentityOutbox.published_at.is_(None),
                    IdentityOutbox.failed_at.is_(None),
                    or_(IdentityOutbox.available_at <= now, IdentityOutbox.available_at.is_(None)),
                )
                .order_by(IdentityOutbox.available_at, IdentityOutbox.id)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
            yield SqlAlchemySessionRevocationPublicationTransaction(row, now) if row else None


class ActivityPreferencePublisherWorker(SessionRevocationPublisherWorker):
    """Reuse the bounded polling lifecycle while validating the preference contract."""

    async def _process(self, transaction):
        publication = transaction.publication
        try:
            event = serialize_preference_event(publication)
        except (KeyError, TypeError, ValueError):
            await transaction.mark_failed("invalid_activity_preference_event")
            return
        attempt = transaction.begin_attempt()
        try:
            await self._event_publisher.publish(event)
        except Exception as failure:
            await transaction.reschedule(
                timedelta(seconds=(1, 2, 4, 8, 16, 30, 60)[min(attempt - 1, 6)]),
                "rabbitmq_unavailable",
            )
            logger.warning(
                "Activity preference publication will retry event_id=%s failure_type=%s",
                publication.event_id,
                type(failure).__name__,
            )
            return
        await transaction.mark_published()


def serialize_preference_event(publication):
    """Validate committed data before it crosses the broker boundary."""
    payload = publication.payload
    user_id = UUID(str(payload["user_id"]))
    preference = payload["activity_preference"]
    version = payload["activity_preference_version"]
    if (
        user_id != publication.user_id
        or preference not in {"automatic", "do_not_disturb", "invisible"}
        or not isinstance(version, str)
        or not version.isascii()
        or not version.isdecimal()
        or int(version) < 1
    ):
        raise ValueError("invalid preference event")
    body = json.dumps(
        {
            "id": str(publication.event_id),
            "type": EVENT_TYPE,
            "occurred_at": publication.created_at.isoformat(),
            "payload": {
                "user_id": str(user_id),
                "activity_preference": preference,
                "activity_preference_version": version,
            },
        },
        separators=(",", ":"),
        sort_keys=True,
    ).encode()
    return SerializedSessionRevocationEvent(
        publication.event_id, EVENT_TYPE, publication.created_at, body
    )
