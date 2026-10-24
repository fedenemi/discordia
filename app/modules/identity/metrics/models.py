"""Persist Users-owned activity days and an immutable rollout coverage boundary.

Activity stores one UUID/day, not request paths or payloads. Session creation rows
already represent every sign-in method and remain a second source for reads.
"""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, Date, DateTime, SmallInteger, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class UserActivityDay(Base):
    """Deduplicate accepted validations without tying history to account lifetime.

    Only a validated identity writes these IDs. There is deliberately no foreign
    key: historical participation must not prevent future account removal or shrink
    when an account is removed. No identity rows or request payloads are copied.
    """

    __tablename__ = "user_activity_days"
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    user_id: Mapped[UUID] = mapped_column(primary_key=True)


class ActivityCoverage(Base):
    """Retain the first installed tracking boundary even when there is no activity."""

    __tablename__ = "user_activity_coverage"
    __table_args__ = (CheckConstraint("id = 1", name="singleton"),)
    id: Mapped[int] = mapped_column(SmallInteger, primary_key=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
