"""Run asynchronous Alembic migrations with the dedicated migration identity.

All module-level ``models`` packages are imported before exposing the shared
metadata so autogeneration can detect models added by future feature modules.
"""

import asyncio
import pkgutil
from importlib import import_module
from logging.config import fileConfig

from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import create_async_engine

from alembic import context
from app import modules
from app.core.config import DatabaseMigrationSettings
from app.db.base import Base

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)


def load_module_models() -> None:
    """Import every feature ``models`` module for Alembic autogeneration."""
    prefix = f"{modules.__name__}."
    for module_info in pkgutil.walk_packages(modules.__path__, prefix):
        if module_info.name.endswith(".models"):
            import_module(module_info.name)


load_module_models()
target_metadata = Base.metadata
migration_settings = DatabaseMigrationSettings()
database_url = migration_settings.url
config.attributes["runtime_role"] = migration_settings.database_runtime_role


def run_migrations_offline() -> None:
    """Generate migration SQL without opening a database connection."""
    context.configure(
        url=database_url.render_as_string(hide_password=False),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
        compare_type=True,
        compare_server_default=True,
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    """Run Alembic's synchronous migration work on an async connection."""
    context.configure(
        connection=connection,
        target_metadata=target_metadata,
        compare_type=True,
        compare_server_default=True,
    )

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """Open and close the dedicated Alembic engine."""
    connectable = create_async_engine(
        database_url,
        poolclass=pool.NullPool,
        connect_args={
            "timeout": migration_settings.database_migration_connect_timeout_seconds,
            "server_settings": {
                "statement_timeout": str(
                    int(migration_settings.database_migration_statement_timeout_seconds * 1000)
                ),
                "lock_timeout": str(
                    int(migration_settings.database_migration_lock_timeout_seconds * 1000)
                ),
            },
        },
        hide_parameters=True,
    )

    try:
        async with connectable.connect() as connection:
            await connection.run_sync(do_run_migrations)
    finally:
        await connectable.dispose()


def run_migrations_online() -> None:
    """Run migrations against the configured PostgreSQL instance."""
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
