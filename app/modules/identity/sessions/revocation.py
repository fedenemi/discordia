"""Build the durable event that accompanies an authoritative session revocation.

Logout and account-security workflows revoke sessions for different reasons, but
their asynchronous consumers receive one versioned contract. Keeping that row builder
here prevents the event shape from drifting between transaction owners.
"""

from datetime import datetime
from uuid import UUID, uuid4

from app.modules.identity.models import IdentityOutbox

SESSION_REVOKED_EVENT_TYPE = "users.session_revoked.v1"


def new_session_revocation_event(
    *,
    user_id: UUID,
    session_id: UUID,
    revoked_at: datetime,
) -> IdentityOutbox:
    """Return one stable-shape outbox row for a newly revoked session."""
    return IdentityOutbox(
        id=uuid4(),
        user_id=user_id,
        event_type=SESSION_REVOKED_EVENT_TYPE,
        payload={
            "user_id": str(user_id),
            "session_id": str(session_id),
            "revoked_at": revoked_at.isoformat(),
        },
    )
