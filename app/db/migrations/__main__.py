"""Apply pending MongoDB migrations with the dedicated migration identity."""

import asyncio

from app.core.config import MongoMigrationCredentials, Settings
from app.db.client import create_mongo_client
from app.db.migrations.runner import run_migrations


async def main() -> None:
    """Run pending migrations and always close the process-scoped client."""
    settings = Settings()
    migration_settings = MongoMigrationCredentials().apply_to(settings.mongodb)
    client = create_mongo_client(migration_settings)

    try:
        applied = await run_migrations(client[settings.mongodb.name])
    finally:
        await client.close()

    if applied:
        print(f"Applied {len(applied)} migration(s).")
    else:
        print("No pending migrations.")


if __name__ == "__main__":
    asyncio.run(main())
