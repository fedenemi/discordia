"""Persistence operations for server creation and bootstrap queries."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.community.models import (
    Channel,
    Membership,
    MembershipRole,
    Role,
    RolePermission,
    Server,
)

# Baseline permissions granted to every member via the default role.
_DEFAULT_ROLE_PERMISSIONS = (
    "view_channels",
    "send_messages",
    "connect_voice",
    "speak",
    "create_invites",
)

_DEFAULT_TEXT_CHANNEL_NAME = "general"
_DEFAULT_VOICE_CHANNEL_NAME = "general"


class ServerBootstrapResult:
    """Return the complete object graph staged by one atomic server bootstrap.

    Keeping the root, owner membership, default role, and channels together lets the
    caller build a response only after one transaction has established every required
    invariant. It is a persistence result, not a second domain model or commit owner.
    """

    __slots__ = ("server", "membership", "role", "channels")

    def __init__(
        self,
        server: Server,
        membership: Membership,
        role: Role,
        channels: list[Channel],
    ) -> None:
        """Retain the staged rows without taking ownership of the transaction."""
        self.server = server
        self.membership = membership
        self.role = role
        self.channels = channels


async def find_server_by_creation_request(
    session: AsyncSession,
    user_id: UUID,
    request_id: UUID,
) -> Server | None:
    """Return an existing server created by the same user and request_id.

    Used for idempotency: if the client retries with the same ``request_id``,
    the service returns the previously created server rather than failing or
    creating a duplicate.
    """
    statement = select(Server).where(
        Server.created_by_user_id == user_id,
        Server.creation_request_id == request_id,
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def find_channels_by_server(
    session: AsyncSession,
    server_id: UUID,
) -> list[Channel]:
    """Return all channels belonging to a server, ordered by creation time."""
    statement = (
        select(Channel)
        .where(Channel.server_id == server_id)
        .order_by(Channel.created_at, Channel.id)
    )
    result = await session.execute(statement)
    return list(result.scalars().all())


async def find_server_for_member(
    session: AsyncSession,
    user_id: UUID,
    server_id: UUID,
) -> Server | None:
    """Return a server only through its current membership authorization boundary.

    Joining by server and user prevents this query from becoming an unrestricted server
    lookup. The caller intentionally maps both a missing root and missing membership to
    the same response so navigation cannot be used to discover inaccessible servers.
    """
    statement = (
        select(Server)
        .join(Membership, Membership.server_id == Server.id)
        .where(Server.id == server_id, Membership.user_id == user_id)
    )
    result = await session.execute(statement)
    return result.scalar_one_or_none()


async def create_server_atomically(
    session: AsyncSession,
    *,
    name: str,
    icon_url: str | None,
    user_id: UUID,
    request_id: UUID,
) -> ServerBootstrapResult:
    """Stage a usable server bootstrap that the caller must commit as one unit.

    The root initially points forward to the owner membership and default role. Their
    deferred, server-scoped foreign keys permit that insertion order but validate the
    completed graph at commit. Baseline permissions, the owner's assignment, and both
    default channels share the same transaction, so failure cannot expose a partially
    initialized community. ``flush`` populates generated values; it is not a commit.
    """
    server_id = uuid4()
    membership_id = uuid4()
    role_id = uuid4()

    # 1. Server — deferred FKs allow forward references.
    server = Server(
        id=server_id,
        name=name,
        icon_url=icon_url,
        created_by_user_id=user_id,
        creation_request_id=request_id,
        owner_membership_id=membership_id,
        default_role_id=role_id,
    )
    session.add(server)

    # 2. Owner membership.
    membership = Membership(
        id=membership_id,
        server_id=server_id,
        user_id=user_id,
    )
    session.add(membership)

    # 3. Default role at hierarchy position 0 (lowest).
    role = Role(
        id=role_id,
        server_id=server_id,
        name="Member",
        hierarchy_position=0,
    )
    session.add(role)

    # 4. Baseline permissions for the default role.
    for permission in _DEFAULT_ROLE_PERMISSIONS:
        session.add(RolePermission(role_id=role_id, permission=permission))

    # 5. Grant the default role to the owner.
    session.add(
        MembershipRole(
            server_id=server_id,
            membership_id=membership_id,
            role_id=role_id,
            assigned_by_user_id=None,
        )
    )

    # 6. Default text and voice channels (no category).
    text_channel = Channel(
        id=uuid4(),
        server_id=server_id,
        category_id=None,
        name=_DEFAULT_TEXT_CHANNEL_NAME,
        kind="text",
    )
    voice_channel = Channel(
        id=uuid4(),
        server_id=server_id,
        category_id=None,
        name=_DEFAULT_VOICE_CHANNEL_NAME,
        kind="voice",
    )
    session.add(text_channel)
    session.add(voice_channel)

    # Flush so generated server_defaults (created_at, etc.) are populated,
    # but leave the final commit to the caller.
    await session.flush()

    return ServerBootstrapResult(
        server=server,
        membership=membership,
        role=role,
        channels=[text_channel, voice_channel],
    )
