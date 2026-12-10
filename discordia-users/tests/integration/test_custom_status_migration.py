"""Exercise the additive status migration against disposable PostgreSQL only."""

import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import httpx
from sqlalchemy import text

from app.core.factory import create_app
from tests.integration.test_profile_postgres import (
    _cleanup_user_and_profile,
    _seed_user_and_profile,
)


async def test_status_upgrade_default_rollback_and_readiness(integration_database, runtime_engine):
    user_id = uuid4()
    await _seed_user_and_profile(runtime_engine, user_id, name="Existing profile")
    app = create_app(integration_database.runtime)
    app.state.settings = integration_database.runtime
    options = dict(
        cwd=Path(__file__).parents[2],
        env=integration_database.migration_environment(),
        capture_output=True,
        text=True,
        timeout=60,
    )

    def migrate(*args):
        result = subprocess.run([sys.executable, "-m", "alembic", *args], **options)
        assert result.returncode == 0, result.stderr

    try:
        migrate("downgrade", "0006_global_activity_metrics")
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            assert (await client.get("/readyz")).status_code == 503
        migrate("upgrade", "head")
        async with runtime_engine.connect() as db:
            row = (
                await db.execute(
                    text("SELECT display_name, custom_status FROM profiles WHERE user_id = :id"),
                    {"id": user_id},
                )
            ).one()
            assert row.display_name == "Existing profile"
            assert row.custom_status == ""
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as client:
            assert (await client.get("/readyz")).status_code == 200
    finally:
        migrate("upgrade", "head")
        await _cleanup_user_and_profile(runtime_engine, user_id)
