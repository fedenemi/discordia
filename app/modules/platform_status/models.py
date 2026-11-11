"""Retain platform announcements and their first publication/resolution actors.

An incident UUID also identifies the publication command. It remains reserved after
resolution so a delayed retry cannot reopen a notice. Staff identifiers are retained
for accountability but never included in the authenticated public status projection.
"""

from datetime import datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class PlatformIncident(Base):
    """Own immutable announcement content and a one-way resolved transition."""

    __tablename__ = "platform_incidents"
    __table_args__ = (
        CheckConstraint("kind IN ('degraded', 'maintenance')", name="kind"),
        CheckConstraint("length(btrim(title)) BETWEEN 1 AND 120", name="title"),
        CheckConstraint("length(btrim(description)) BETWEEN 1 AND 2000", name="description"),
        CheckConstraint(
            "cardinality(services) BETWEEN 1 AND 5 AND services <@ "
            "ARRAY['gateway','users','servers','communications','notifications']::varchar[]",
            name="services",
        ),
        CheckConstraint(
            "(resolved_at IS NULL) = (resolved_by IS NULL) AND "
            "(resolved_at IS NULL OR resolved_at >= created_at)",
            name="resolution",
        ),
        Index("ix_platform_incidents_active", "id", postgresql_where=text("resolved_at IS NULL")),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(120))
    description: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(String(16))
    services: Mapped[list[str]] = mapped_column(ARRAY(String()))
    created_by: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    resolved_by: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
