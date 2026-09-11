"""Provide the SQLAlchemy base class for tables owned by the Users service.

Every Users ORM model inherits from ``Base`` and therefore contributes its table to
one metadata registry. Runtime readiness checks and Alembic migrations inspect that
same registry. The naming convention gives constraints and indexes predictable
database names across generated migrations.
"""

from sqlalchemy import MetaData
from sqlalchemy.ext.asyncio import AsyncAttrs
from sqlalchemy.orm import DeclarativeBase


class Base(AsyncAttrs, DeclarativeBase):
    """Keep Users models and naming conventions in their own metadata registry."""

    metadata = MetaData(
        naming_convention={
            "pk": "pk_%(table_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "uq": "uq_%(table_name)s_%(column_0_name)s",
            "ix": "ix_%(table_name)s_%(column_0_name)s",
        }
    )
