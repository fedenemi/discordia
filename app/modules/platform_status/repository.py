"""Persist incidents and read bounded pages with one authoritative aggregate snapshot.

The UUID primary key serializes competing copies of a publication. Resolution locks
the retained row before checking its state. Each mutation commits before returning,
together with a live cue that tells connected clients to read the status again;
clients still reconcile using authenticated HTTP, so the cue carries no state.
"""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import func, select, true
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.modules.live.events import platform_status_changed
from app.modules.platform_status.models import PlatformIncident
from app.modules.platform_status.schemas import Incident, PublishIncident, StatusSnapshot
from app.modules.platform_status.service import IncidentConflict, IncidentNotFound, declared_state


class SqlAlchemyIncidentRepository:
    """Use one request session; aggregate and page share a single SQL statement snapshot."""

    def __init__(self, session: AsyncSession):
        self.session = session

    async def snapshot(self, cursor: UUID | None, limit: int) -> StatusSnapshot:
        """Keep aggregate status independent of pagination, even on an empty last page.

        The left join preserves the count when no page rows remain. UUID ordering
        needs no mutable anchor lookup: resolving an earlier incident cannot invalidate
        its cursor. Pages are current reads, not a frozen multi-request snapshot.
        """
        active = PlatformIncident.resolved_at.is_(None)
        summary = (
            select(
                func.count().label("count"),
                func.bool_or(PlatformIncident.kind == "degraded").label("degraded"),
            )
            .where(active)
            .subquery()
        )
        page_query = select(PlatformIncident).where(active)
        if cursor is not None:
            page_query = page_query.where(PlatformIncident.id > cursor)
        page = aliased(
            PlatformIncident, page_query.order_by(PlatformIncident.id).limit(limit + 1).subquery()
        )
        rows = (
            await self.session.execute(
                select(summary.c.count, summary.c.degraded, page)
                .select_from(summary)
                .outerjoin(page, true())
                .order_by(page.id)
            )
        ).all()
        count, degraded, _ = rows[0]
        incidents = [Incident.model_validate(row[2]) for row in rows if row[2] is not None]
        return StatusSnapshot(
            status=declared_state(count, bool(degraded)),
            active_count=count,
            incidents=incidents[:limit],
            next_cursor=incidents[limit - 1].id if len(incidents) > limit else None,
        )

    async def publish(self, actor: UUID, command: PublishIncident) -> Incident:
        """Let the unique key arbitrate retries and compare the original immutable payload.

        PostgreSQL waits for a competing insert before resolving ON CONFLICT. The
        following read sees its committed row; reuse by another actor or with changed
        content is rejected. A transaction failure rolls back the entire command.
        """
        async with self.session.begin():
            values = command.model_dump()
            inserted = await self.session.execute(
                insert(PlatformIncident)
                .values(**values, created_by=actor, created_at=datetime.now(UTC))
                .on_conflict_do_nothing(index_elements=[PlatformIncident.id])
                .returning(PlatformIncident.id)
            )
            created = inserted.first() is not None
            row = (
                await self.session.scalars(
                    select(PlatformIncident)
                    .where(PlatformIncident.id == command.id)
                    .with_for_update()
                )
            ).one()
            if row.created_by != actor or any(
                getattr(row, key) != value for key, value in values.items()
            ):
                raise IncidentConflict
            if created:
                # A retried publication changes nothing and announces nothing.
                self.session.add(platform_status_changed(actor))
            result = Incident.model_validate(row)
        return result

    async def resolve(self, actor: UUID, incident_id: UUID) -> Incident:
        """Serialize resolutions and preserve the first actor/time under retry or races."""
        async with self.session.begin():
            row = (
                await self.session.scalars(
                    select(PlatformIncident)
                    .where(PlatformIncident.id == incident_id)
                    .with_for_update()
                )
            ).one_or_none()
            if row is None:
                raise IncidentNotFound
            if row.resolved_at is None:
                row.resolved_at = max(datetime.now(UTC), row.created_at)
                row.resolved_by = actor
                self.session.add(platform_status_changed(actor))
            result = Incident.model_validate(row)
        return result
