"""Record client-facing live events beside the mutation that causes them.

Servers owns community data and who may see it. When a mutation commits, the
same transaction stores one ``servers.live_dispatch.v1`` outbox row carrying the
exact object clients will receive and the audience allowed to receive it. The
existing outbox worker publishes it; every Communications process relays it to
its connected sockets without reading or reshaping the data. This module also
answers the two delivery-time questions Communications asks: which servers a
connecting user belongs to, and which connected members an audience selects.

The contract, audiences and event catalog are defined in
``discordia-infra/docs/contracts/realtime-gateway-v1.md``. Live events repeat
state the authoritative tables already hold: a client that misses one repairs
itself by reconnecting and re-reading, so they are never the source of truth.
"""

import json
from datetime import datetime
from uuid import UUID

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import access_repository
from app.modules.community.live_schemas import (
    ServerAudienceDecisionRequest,
    ServerAudienceDecisionResponse,
    UserServerScope,
    UserServerScopesRequest,
    UserServerScopesResponse,
)
from app.modules.community.models import CommunityOutbox, Membership, Server

# Defined here, not in the event registry, because the repositories that record
# live events are themselves imported by that registry.
LIVE_DISPATCH_EVENT = "servers.live_dispatch.v1"
MAX_LIVE_DATA_BYTES = 16 * 1024
SERVER_MEMBERS: dict[str, object] = {"kind": "server_members"}


def server_permission_audience(permission: str) -> dict[str, object]:
    """Select members who hold the permission guarding the matching HTTP read."""
    return {"kind": "server_permission", "permission": permission}


def record_user_live_event(
    session: AsyncSession,
    *,
    server_id: UUID,
    access_version: int,
    user_id: UUID,
    event: str,
    data: dict[str, object],
) -> None:
    """Queue an event for one user's own sockets, outside the server sequence.

    It tells a user's other devices that their own server list changed (they
    joined, created or left a server). The payload carries no server sequence:
    the recipient may not hold that server's scope, and the handler only sets
    state the payload names, so a repeated delivery is harmless.
    """
    session.add(
        CommunityOutbox(
            server_id=server_id,
            event_type=LIVE_DISPATCH_EVENT,
            access_version=access_version,
            payload={
                "audience": {"kind": "users", "user_ids": [str(user_id)]},
                "event": event,
                "data": data,
            },
        )
    )


STAFF_SERVERS_CHANGED = "staff.servers.changed"


def record_staff_live_event(
    session: AsyncSession,
    *,
    server_id: UUID,
    access_version: int,
    event: str,
    data: dict[str, object],
) -> None:
    """Queue an event for connected platform staff, outside the server sequence.

    Backoffice sessions hold no server scope, so the event carries no sequence
    and is addressed by the ``staff`` audience, which Communications resolves
    from the staff flag Gateway asserted at the socket handshake. The payload
    names only the server: the Backoffice reads the directory row again through
    its staff-authorized endpoint, so nothing here needs its own access rule.
    """
    session.add(
        CommunityOutbox(
            server_id=server_id,
            event_type=LIVE_DISPATCH_EVENT,
            access_version=access_version,
            payload={"audience": {"kind": "staff"}, "event": event, "data": data},
        )
    )


async def record_server_live_event(
    session: AsyncSession,
    server_id: UUID,
    audience: dict[str, object],
    event: str,
    data: dict[str, object],
) -> None:
    """Queue one sequenced live event for a writer that holds no loaded ``Server``.

    Moderation, invitation, report and ownership writers change their rows with
    SQL statements under the server lock. The sequence is advanced the same
    way: the ``UPDATE`` takes (or re-enters) the row lock, so values follow
    commit order exactly as in ``record_live_event``. The event commits or rolls
    back with the caller's change.

    Events for data only moderators may read name a permission audience and carry
    no record: Communications asks Servers who holds that permission at delivery
    time, and each recipient re-reads the list through its own authorized HTTP
    request.
    """
    row = (
        await session.execute(
            update(Server)
            .where(Server.id == server_id)
            .values(live_seq=Server.live_seq + 1)
            .returning(Server.live_seq, Server.access_version)
        )
    ).one()
    session.add(
        CommunityOutbox(
            server_id=server_id,
            event_type=LIVE_DISPATCH_EVENT,
            access_version=row.access_version,
            payload={
                "audience": audience,
                "event": event,
                "server_id": str(server_id),
                "seq": str(row.live_seq),
                "data": data,
            },
        )
    )


MUTE_EVENT = "server.member.mute_updated"


async def record_mute_live_events(
    session: AsyncSession,
    *,
    server_id: UUID,
    mute_id: UUID,
    user_id: UUID,
    membership_id: UUID,
    restricted: bool,
    effective_until: datetime | None,
) -> None:
    """Announce a mute or its end, including the end nobody commands.

    A mute expires by the clock, with no request and therefore no transaction to
    attach an event to. So when a mute is created, its expiry announcement is
    written at once with ``available_at`` set to the deadline; the outbox worker
    publishes it when that instant arrives, without anyone polling for expired
    mutes. A manual revocation deletes that pending row and announces the end
    itself, so a client is never told twice.

    The scheduled row carries no sequence: its number would be assigned now but
    delivered later, behind newer events, and clients treat a sequence that goes
    backwards as a reason to re-read everything.
    """
    data: dict[str, object] = {
        "mute_id": str(mute_id),
        "user_id": str(user_id),
        "membership_id": str(membership_id),
        "restricted": restricted,
        "effective_until": effective_until.isoformat() if effective_until else None,
    }
    await record_server_live_event(session, server_id, SERVER_MEMBERS, MUTE_EVENT, data)
    pending_expiry = (
        CommunityOutbox.server_id == server_id,
        CommunityOutbox.event_type == LIVE_DISPATCH_EVENT,
        CommunityOutbox.published_at.is_(None),
        CommunityOutbox.payload["event"].astext == MUTE_EVENT,
        CommunityOutbox.payload["data"]["mute_id"].astext == str(mute_id),
        CommunityOutbox.payload["seq"].astext.is_(None),
    )
    if not restricted or effective_until is None:
        await session.execute(delete(CommunityOutbox).where(*pending_expiry))
        return
    access_version = await session.scalar(
        select(Server.access_version).where(Server.id == server_id)
    )
    session.add(
        CommunityOutbox(
            server_id=server_id,
            event_type=LIVE_DISPATCH_EVENT,
            access_version=access_version,
            available_at=effective_until,
            payload={
                "audience": SERVER_MEMBERS,
                "event": MUTE_EVENT,
                "server_id": str(server_id),
                "data": {**data, "restricted": False, "effective_until": None},
            },
        )
    )


async def record_membership_live_events(
    session: AsyncSession,
    *,
    server_id: UUID,
    user_id: UUID,
    membership_id: UUID,
    present: bool,
) -> None:
    """Announce a join or removal to the other members and to the user's devices.

    Membership writers change the server row with SQL statements instead of a
    loaded ``Server``. The sequence is therefore advanced here the same way: the
    ``UPDATE`` takes the row lock, so values still follow commit order. The
    members' event lets open member lists re-read; the user's own event lets
    their server list follow. Both commit or roll back with the membership
    change in the caller's transaction.
    """
    row = (
        await session.execute(
            update(Server)
            .where(Server.id == server_id)
            .values(live_seq=Server.live_seq + 1)
            .returning(Server.live_seq, Server.access_version)
        )
    ).one()
    session.add(
        CommunityOutbox(
            server_id=server_id,
            event_type=LIVE_DISPATCH_EVENT,
            access_version=row.access_version,
            payload={
                "audience": SERVER_MEMBERS,
                "event": "server.member.joined" if present else "server.member.removed",
                "server_id": str(server_id),
                "seq": str(row.live_seq),
                "data": {"user_id": str(user_id), "membership_id": str(membership_id)},
            },
        )
    )
    record_user_live_event(
        session,
        server_id=server_id,
        access_version=row.access_version,
        user_id=user_id,
        event="server.joined" if present else "server.left",
        data={"server_id": str(server_id)},
    )


def record_navigation_changed(session: AsyncSession, server: Server) -> None:
    """Tell every member that the channel tree changed, without describing it.

    Navigation is different for each viewer: Servers filters channels by the
    viewer's current grants and adds per-viewer capability hints. One shared
    payload could not be patched into every member's tree without either leaking
    a hidden channel or guessing another member's visibility, so this event
    names no channel and carries only the order revision. Each client re-reads
    its own authorized tree once, in response to this event and never on a timer.
    The caller must hold the server row lock, as for every live event.
    """
    record_live_event(
        session,
        server,
        SERVER_MEMBERS,
        "server.navigation.changed",
        {"order_version": str(server.order_version)},
    )


def record_live_event(
    session: AsyncSession,
    server: Server,
    audience: dict[str, object],
    event: str,
    data: dict[str, object],
) -> None:
    """Queue one live event in the caller's transaction and advance the sequence.

    The caller must hold the server row lock it already takes for the mutation:
    that lock is what makes ``live_seq`` increase in commit order, so a client
    can treat a lower value as a regression. The caller owns commit and rollback,
    which keeps the event atomic with the state it describes; a rolled-back
    mutation leaves neither a row nor a consumed sequence value.

    ``data`` must already be JSON-ready and shaped like the HTTP representation
    of the same resource. A payload above the contract's 16 KiB limit is replaced
    by ``None``, which Communications delivers as a resync so the client re-reads
    instead of receiving a truncated object.
    """
    server.live_seq += 1
    encoded = json.dumps(data, separators=(",", ":")).encode("utf-8")
    session.add(
        CommunityOutbox(
            server_id=server.id,
            event_type=LIVE_DISPATCH_EVENT,
            access_version=server.access_version,
            payload={
                "audience": audience,
                "event": event,
                "server_id": str(server.id),
                "seq": str(server.live_seq),
                "data": data if len(encoded) <= MAX_LIVE_DATA_BYTES else None,
            },
        )
    )


async def get_user_server_scopes(
    session: AsyncSession, request: UserServerScopesRequest
) -> UserServerScopesResponse:
    """List the user's active memberships with each server's live sequence.

    Communications registers these as the scopes a new session socket may
    receive ``server_members`` events for. Suspended and deleted servers are
    omitted, matching what the member can read. One statement reads membership
    and sequence together; the answer is a snapshot that later membership events
    keep current, not a lease.
    """
    result = await session.execute(
        select(Server.id, Membership.id, Server.live_seq)
        .join(Membership, Membership.server_id == Server.id)
        .where(
            Membership.user_id == request.user_id,
            Server.suspended_at.is_(None),
            Server.deleted_at.is_(None),
        )
        .order_by(Server.id)
    )
    return UserServerScopesResponse(
        servers=[
            UserServerScope(server_id=server_id, membership_id=membership_id, live_seq=str(seq))
            for server_id, membership_id, seq in result.all()
        ]
    )


async def get_server_audience_decision(
    session: AsyncSession, request: ServerAudienceDecisionRequest
) -> ServerAudienceDecisionResponse:
    """Return the candidates currently allowed to receive a restricted event."""
    allowed: set[UUID] = await access_repository.find_live_audience_user_ids(
        session,
        server_id=request.server_id,
        user_ids=request.user_ids,
        permission=request.permission,
        channel_id=request.channel_id,
    )
    return ServerAudienceDecisionResponse(allowed_user_ids=sorted(allowed, key=str))
