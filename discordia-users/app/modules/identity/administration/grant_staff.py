"""Operator command that gives one existing account global staff authority.

Registration always creates non-staff accounts and every administrative HTTP
operation requires a staff actor, so the first Backoffice user cannot be created
through the API. This module is that bootstrap, and it is deliberately not a
route: the only caller is a person who already holds the operator database
identity. Run it from a shell, never from application startup::

    python -m app.modules.identity.administration.grant_staff learner@example.com

It reads the same ``DATABASE_*`` migration settings as Alembic and connects with
the migration identity, not the API's runtime identity. The database does not
force that choice: the initial migration also lets the runtime role update
``users`` and append ``account_actions``. The migration settings are used because
an operator already holds exactly this configuration for ``alembic upgrade head``
and it is complete with six variables, whereas the runtime settings would demand
the signing key and the other API secrets just to change one flag. The running
service cannot promote accounts only because no route or startup hook calls this
code; keep it that way. The engine is created for one command and disposed
afterwards; importing this module opens no connection.

Output names the account by its UUID only. The email and the database address
or credentials are never printed, so the command is safe to run in a recorded
terminal. Exit codes: ``0`` granted or already staff, ``1`` no such account,
``2`` invalid usage or configuration, ``3`` the database refused or was
unreachable.
"""

import argparse
import asyncio
import sys

import asyncpg
from pydantic import ValidationError
from sqlalchemy import pool
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.core.config import DatabaseMigrationSettings
from app.modules.identity.administration.repository import SqlAlchemyStaffGrantRepository
from app.modules.identity.administration.service import (
    AdministrativeAccountNotFoundError,
    StaffGrantResult,
    grant_staff_by_email,
)

EXIT_OK = 0
EXIT_ACCOUNT_NOT_FOUND = 1
EXIT_INVALID_CONFIGURATION = 2
EXIT_DATABASE_FAILURE = 3


async def run_grant(settings: DatabaseMigrationSettings, email: str) -> StaffGrantResult:
    """Run one grant on a short-lived connection owned by this command.

    No pool is kept because the process exits after one transaction. The
    migration connect, statement and lock timeouts bound the wait for the account
    lock, so a stuck concurrent transaction fails the command instead of hanging
    it. ``hide_parameters`` keeps the email out of any SQLAlchemy error text.
    """
    engine = create_async_engine(
        settings.url,
        poolclass=pool.NullPool,
        connect_args={
            "timeout": settings.database_migration_connect_timeout_seconds,
            "server_settings": {
                "statement_timeout": str(
                    int(settings.database_migration_statement_timeout_seconds * 1000)
                ),
                "lock_timeout": str(int(settings.database_migration_lock_timeout_seconds * 1000)),
            },
        },
        hide_parameters=True,
    )
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            return await grant_staff_by_email(SqlAlchemyStaffGrantRepository(session), email)
    finally:
        await engine.dispose()


def describe(result: StaffGrantResult) -> str:
    """Explain the outcome and what the account owner must do next."""
    if result.newly_granted:
        message = (
            f"Granted platform staff to account {result.user_id}. "
            f"Revoked {result.revoked_sessions} open session(s); "
            "sign in again to use the Backoffice."
        )
    else:
        message = f"Account {result.user_id} is already platform staff; nothing changed."
    if result.status == "suspended":
        message += " This account is suspended and cannot sign in until it is reactivated."
    return message


def main(argv: list[str] | None = None) -> int:
    """Parse the email, run the grant and translate every expected failure.

    Failures are reported as fixed messages plus, at most, setting names or an
    exception class name. Raw driver errors are not printed because they can
    contain the database address or role. A database failure can leave the outcome
    unknown (for example a connection lost during commit), so the message says to
    run the command again rather than claiming nothing changed; repeating it is
    safe because an account that is already staff is left untouched.

    ``asyncpg.PostgresError`` is caught beside SQLAlchemy's own errors because a
    connection the server rejects (wrong password, unknown database) is raised by
    the driver before SQLAlchemy has a connection to wrap errors for. Uncaught, it
    would end the process with a traceback and Python's exit status ``1``, which
    this command reserves for an unknown account.
    """
    parser = argparse.ArgumentParser(
        prog="python -m app.modules.identity.administration.grant_staff",
        description="Give an existing Discordia account global platform staff authority.",
    )
    parser.add_argument("email", help="email of an already registered account")
    arguments = parser.parse_args(argv)
    try:
        settings = DatabaseMigrationSettings()
    except ValidationError as error:
        names = sorted({str(item["loc"][0]).upper() for item in error.errors() if item["loc"]})
        print(f"Missing or invalid database settings: {', '.join(names)}.", file=sys.stderr)
        return EXIT_INVALID_CONFIGURATION
    try:
        result = asyncio.run(run_grant(settings, arguments.email))
    except AdministrativeAccountNotFoundError:
        print(
            "No account is registered with that email. Register it first, then run this again.",
            file=sys.stderr,
        )
        return EXIT_ACCOUNT_NOT_FOUND
    except (SQLAlchemyError, asyncpg.PostgresError, OSError) as error:
        print(
            f"The database did not confirm the grant ({type(error).__name__}). "
            "Check the DATABASE_* settings and run the command again; repeating it is safe.",
            file=sys.stderr,
        )
        return EXIT_DATABASE_FAILURE
    print(describe(result))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
