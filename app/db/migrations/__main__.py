"""Apply pending MongoDB migrations with the dedicated migration identity."""

import asyncio

from pymongo import ReadPreference
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.core.config import MongoMigrationSettings
from app.db.client import create_mongo_client
from app.db.migrations.runner import run_migrations


async def main() -> None:
    """Run pending migrations and always close the process-scoped client."""
    migration_settings = MongoMigrationSettings().to_mongo_settings()
    client = create_mongo_client(migration_settings)
    database = client.get_database(
        migration_settings.name,
        read_preference=ReadPreference.PRIMARY,
        read_concern=ReadConcern("majority"),
        write_concern=WriteConcern("majority"),
    )

    try:
        applied = await run_migrations(database)
    finally:
        await client.close()

    if applied:
        print(f"Applied {len(applied)} migration(s).")
    else:
        print("No pending migrations.")


if __name__ == "__main__":
    asyncio.run(main())
