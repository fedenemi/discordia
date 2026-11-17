"""Build the live cues Users sends to connected clients through the session socket.

Contract: ``discordia-infra/docs/contracts/realtime-gateway-v1.md``. Users names
the audience and the client event; Communications relays ``data`` unchanged to
the matching sockets. Every event here is a cue, not a copy of state: clients
re-read through the existing authenticated endpoints, so visibility rules stay
in one place and a lost or duplicated cue cannot leave anyone with wrong data.
"""

from uuid import UUID, uuid4

from app.modules.identity.models import IdentityOutbox

LIVE_DISPATCH_EVENT = "users.live_dispatch.v1"

PROFILE_UPDATED = "user.profile.updated"
BLOCKS_CHANGED = "user.blocks.changed"
PLATFORM_STATUS_CHANGED = "platform.status.changed"

STAFF_ACCOUNTS_CHANGED = "staff.accounts.changed"

EVERYONE: dict[str, object] = {"kind": "everyone"}
STAFF: dict[str, object] = {"kind": "staff"}


def only_user(user_id: UUID) -> dict[str, object]:
    """Address every session of one account, for state only that account may see."""
    return {"kind": "users", "user_ids": [str(user_id)]}


def live_event(
    owner_user_id: UUID,
    audience: dict[str, object],
    event: str,
    data: dict[str, object] | None = None,
) -> IdentityOutbox:
    """Return the outbox row for one cue; the caller adds it to its own transaction.

    Adding the row in the transaction that changes the state is what guarantees
    the cue is sent if and only if the change committed. ``owner_user_id`` is
    the account whose action caused it; the outbox requires an owning account
    and it is not disclosed to recipients. ``data`` must stay small and free of
    anything the audience may not see, because it is delivered as written.
    """
    return IdentityOutbox(
        id=uuid4(),
        user_id=owner_user_id,
        event_type=LIVE_DISPATCH_EVENT,
        payload={"audience": audience, "event": event, "data": data or {}},
    )


def profile_updated(user_id: UUID) -> IdentityOutbox:
    """Tell every connected client that this account's public profile changed.

    The audience is everyone because Users does not know who shares a server or
    a conversation with the account. Only the identifier travels; a client that
    is showing that profile re-reads it, and Users applies its visibility rules
    to that read as usual.
    """
    return live_event(user_id, EVERYONE, PROFILE_UPDATED, {"user_id": str(user_id)})


def blocks_changed(blocker_user_id: UUID) -> IdentityOutbox:
    """Tell the blocker's own sessions; the blocked account is never informed."""
    return live_event(blocker_user_id, only_user(blocker_user_id), BLOCKS_CHANGED)


def platform_status_changed(actor_user_id: UUID) -> IdentityOutbox:
    """Tell every connected client that the declared platform status changed."""
    return live_event(actor_user_id, EVERYONE, PLATFORM_STATUS_CHANGED)


def staff_accounts_changed(actor_user_id: UUID, user_id: UUID) -> IdentityOutbox:
    """Tell connected platform staff that an account was suspended or reactivated.

    Communications resolves the staff audience from the flag Gateway asserted at
    the socket handshake, so ordinary users never receive it. Only the account
    identifier travels; the Backoffice reads the directory again through its
    staff-authorized endpoint. The affected account itself is told nothing here:
    suspension already revokes its sessions through the existing event.
    """
    return live_event(actor_user_id, STAFF, STAFF_ACCOUNTS_CHANGED, {"user_id": str(user_id)})
