"""Build the durable event that accompanies an authoritative session revocation.

Logout and account-security workflows revoke sessions for different reasons, but
their asynchronous consumers receive one versioned contract. Keeping that row builder
here prevents the event shape from drifting between transaction owners.
"""

import logging
from datetime import datetime
from uuid import UUID, uuid4

from app.modules.identity.models import IdentityOutbox

logger = logging.getLogger(__name__)

SESSION_REVOKED_EVENT_TYPE = "users.session_revoked.v1"


def new_session_revocation_event(
    *,
    user_id: UUID,
    session_id: UUID,
    revoked_at: datetime,
) -> IdentityOutbox:
    """Return one stable-shape outbox row for a newly revoked session.

    Every revocation path builds its event here, so this is also where each revoked
    session is logged. The line names the event identifier because the outbox row
    does not store the request identifier: the request that revoked a session and
    the later background publication of this event are matched through ``event_id``.
    The row is only staged at this point; it and the revocation commit together.
    """
    event_id = uuid4()
    logger.info(
        "Session revoked; revocation event staged",
        extra={"user_id": user_id, "session_id": session_id, "event_id": event_id},
    )
    return IdentityOutbox(
        id=event_id,
        user_id=user_id,
        event_type=SESSION_REVOKED_EVENT_TYPE,
        payload={
            "user_id": str(user_id),
            "session_id": str(session_id),
            "revoked_at": revoked_at.isoformat(),
        },
    )
