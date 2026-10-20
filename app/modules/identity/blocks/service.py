"""Apply directed block policy independently of HTTP and SQLAlchemy details."""

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol
from uuid import UUID

from app.modules.identity.blocks.schemas import (
    BlockedUserSummary,
    ContactDecisionRequest,
    ContactDecisionResponse,
    UserBlockListQuery,
    UserBlockListResponse,
    UserBlockStateResponse,
)


@dataclass(frozen=True, slots=True)
class UserBlockPosition:
    blocked_user_id: UUID
    created_at: datetime


class SelfBlockError(Exception):
    """Reject a relation whose owner and target are the same account."""


class BlockTargetNotFoundError(Exception):
    """Report an absent target without leaking any account attributes."""


class InvalidUserBlockCursorError(Exception):
    """Require a fresh page when its current owner no longer has the anchor."""


class UserBlockRepository(Protocol):
    """Persist mutations atomically and expose only block-specific projections."""

    async def add_block(self, blocker_user_id: UUID, blocked_user_id: UUID) -> bool: ...

    async def remove_block(self, blocker_user_id: UUID, blocked_user_id: UUID) -> None: ...

    async def contains(self, blocker_user_id: UUID, blocked_user_id: UUID) -> bool: ...

    async def find_cursor(
        self, blocker_user_id: UUID, cursor: UUID
    ) -> UserBlockPosition | None: ...

    async def list_blocks(
        self,
        blocker_user_id: UUID,
        limit: int,
        position: UserBlockPosition | None,
    ) -> list[BlockedUserSummary]: ...


async def block_user(
    repository: UserBlockRepository,
    *,
    blocker_user_id: UUID,
    blocked_user_id: UUID,
) -> None:
    """Create one directed relation; repeated or concurrent requests are no-ops."""
    if blocker_user_id == blocked_user_id:
        raise SelfBlockError
    if not await repository.add_block(blocker_user_id, blocked_user_id):
        raise BlockTargetNotFoundError


async def unblock_user(
    repository: UserBlockRepository,
    *,
    blocker_user_id: UUID,
    blocked_user_id: UUID,
) -> None:
    """Remove the caller-owned relation; absence remains a successful no-op."""
    await repository.remove_block(blocker_user_id, blocked_user_id)


async def get_user_block_state(
    repository: UserBlockRepository,
    *,
    blocker_user_id: UUID,
    blocked_user_id: UUID,
) -> UserBlockStateResponse:
    """Return only whether the caller currently owns the requested relation."""
    return UserBlockStateResponse(
        blocked=await repository.contains(blocker_user_id, blocked_user_id)
    )


async def list_user_blocks(
    repository: UserBlockRepository,
    *,
    blocker_user_id: UUID,
    query: UserBlockListQuery,
) -> UserBlockListResponse:
    """Read one live page and reject anchors not owned by the authenticated caller."""
    position = None
    if query.cursor is not None:
        position = await repository.find_cursor(blocker_user_id, query.cursor)
        if position is None:
            raise InvalidUserBlockCursorError
    rows = await repository.list_blocks(blocker_user_id, query.limit, position)
    page = rows[: query.limit]
    return UserBlockListResponse(
        blocks=page,
        next_cursor=page[-1].user_id if len(rows) > query.limit else None,
    )


async def decide_private_contact(
    repository: UserBlockRepository,
    request: ContactDecisionRequest,
) -> ContactDecisionResponse:
    """Deny only when the recipient has blocked the proposed initiator.

    Existence, account status, conversation admission, and call lifecycle remain
    responsibilities of their owning services. Same-user contact has no block edge
    and is therefore outside this policy's denial condition.
    """
    denied = await repository.contains(
        blocker_user_id=request.recipient_user_id,
        blocked_user_id=request.initiator_user_id,
    )
    return ContactDecisionResponse(allowed=not denied)
