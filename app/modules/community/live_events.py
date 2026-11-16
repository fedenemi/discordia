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
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community import access_repository
from app.modules.community.community_events import LIVE_DISPATCH_EVENT
from app.modules.community.live_schemas import (
    ServerAudienceDecisionRequest,
    ServerAudienceDecisionResponse,
    UserServerScope,
    UserServerScopesRequest,
    UserServerScopesResponse,
)
from app.modules.community.models import CommunityOutbox, Membership, Server

MAX_LIVE_DATA_BYTES = 16 * 1024
SERVER_MEMBERS: dict[str, object] = {"kind": "server_members"}


def server_permission_audience(permission: str) -> dict[str, object]:
    """Select members who hold the permission guarding the matching HTTP read."""
    return {"kind": "server_permission", "permission": permission}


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
