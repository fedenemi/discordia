"""Persist directed user blocks and serve bounded policy-specific projections."""

from uuid import UUID

from sqlalchemy import delete, exists, select, tuple_
from sqlalchemy.dialects.postgresql import insert as postgresql_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.identity.blocks.schemas import BlockedUserSummary
from app.modules.identity.blocks.service import UserBlockPosition
from app.modules.identity.models import User, UserBlock
from app.modules.live.events import blocks_changed


class SqlAlchemyUserBlockRepository:
    """Use one request-scoped session and explicit mutation transactions.

    The composite key plus ``ON CONFLICT DO NOTHING`` makes simultaneous repeats
    converge without surfacing an integrity race. Reads select no account secrets.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def add_block(self, blocker_user_id: UUID, blocked_user_id: UUID) -> bool:
        """Verify the target and insert the relation in the same transaction."""
        async with self._session.begin():
            target_exists = await self._session.scalar(
                select(exists().where(User.id == blocked_user_id))
            )
            if not target_exists:
                return False
            await self._session.execute(
                postgresql_insert(UserBlock)
                .values(
                    blocker_user_id=blocker_user_id,
                    blocked_user_id=blocked_user_id,
                )
                .on_conflict_do_nothing(
                    index_elements=[UserBlock.blocker_user_id, UserBlock.blocked_user_id]
                )
            )
            # The blocker's other sessions refresh their list; a repeat is harmless.
            self._session.add(blocks_changed(blocker_user_id))
        return True

    async def remove_block(self, blocker_user_id: UUID, blocked_user_id: UUID) -> None:
        """Delete only the authenticated caller's edge and make absence a no-op."""
        async with self._session.begin():
            await self._session.execute(
                delete(UserBlock).where(
                    UserBlock.blocker_user_id == blocker_user_id,
                    UserBlock.blocked_user_id == blocked_user_id,
                )
            )
            self._session.add(blocks_changed(blocker_user_id))

    async def contains(self, blocker_user_id: UUID, blocked_user_id: UUID) -> bool:
        """Answer the directed policy question without loading either account."""
        value = await self._session.scalar(
            select(
                exists().where(
                    UserBlock.blocker_user_id == blocker_user_id,
                    UserBlock.blocked_user_id == blocked_user_id,
                )
            )
        )
        return bool(value)

    async def find_cursor(self, blocker_user_id: UUID, cursor: UUID) -> UserBlockPosition | None:
        """Resolve an anchor only within its current authenticated owner."""
        row = (
            await self._session.execute(
                select(UserBlock.blocked_user_id, UserBlock.created_at).where(
                    UserBlock.blocker_user_id == blocker_user_id,
                    UserBlock.blocked_user_id == cursor,
                )
            )
        ).one_or_none()
        if row is None:
            return None
        return UserBlockPosition(blocked_user_id=row.blocked_user_id, created_at=row.created_at)

    async def list_blocks(
        self,
        blocker_user_id: UUID,
        limit: int,
        position: UserBlockPosition | None,
    ) -> list[BlockedUserSummary]:
        """Read one lookahead ordered by creation time and UUID tie-breaker."""
        statement = select(
            UserBlock.blocked_user_id.label("user_id"),
            UserBlock.created_at.label("blocked_at"),
        ).where(UserBlock.blocker_user_id == blocker_user_id)
        if position is not None:
            statement = statement.where(
                tuple_(UserBlock.created_at, UserBlock.blocked_user_id)
                < tuple_(position.created_at, position.blocked_user_id)
            )
        statement = statement.order_by(
            UserBlock.created_at.desc(), UserBlock.blocked_user_id.desc()
        ).limit(limit + 1)
        rows = (await self._session.execute(statement)).mappings().all()
        return [BlockedUserSummary.model_validate(row) for row in rows]
