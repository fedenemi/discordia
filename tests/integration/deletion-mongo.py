"""Seed and inspect only this disposable fixture's Communications-owned state."""

import asyncio
import json
import sys
from datetime import UTC, datetime
from uuid import UUID, uuid4

sys.path.insert(0, "/app")

from bson.int64 import Int64

from app.core.config import Settings
from app.db.client import create_mongo_client


async def main(mode: str, server: str, channel: str) -> None:
    """Keep unrelated community data available as a cleanup isolation assertion."""
    settings = Settings()
    client = create_mongo_client(settings.mongodb)
    database = client.get_database(settings.mongodb.name)
    server_id, channel_id = UUID(server), UUID(channel)
    try:
        if mode == "seed":
            now = datetime.now(UTC)
            await database.channel_streams.insert_one({
                "_id": channel_id, "server_id": server_id, "last_sequence": Int64(1),
                "last_message_at": now, "created_at": now, "deleted_at": None,
                "deletion_event_id": None, "history_purged_at": None, "purge_event_id": None,
            })
            await database.messages.insert_one({
                "_id": uuid4(), "server_id": server_id, "channel_id": channel_id,
                "author_id": UUID("00000000-0000-4000-8000-000000000002"),
                "client_message_id": uuid4(), "sequence": Int64(1),
                "content": "Disposable deletion fixture message", "created_at": now,
            })
        elif mode == "check":
            stream = await database.server_streams.find_one({"_id": server_id})
            print(json.dumps({
                "messages": await database.messages.count_documents({"server_id": server_id}),
                "channels": await database.channel_streams.count_documents({"server_id": server_id}),
                "purged": bool(stream and stream.get("history_purged_at")),
            }))
        else:
            raise ValueError("Unknown fixture action")
    finally:
        await client.close()


if __name__ == "__main__":
    asyncio.run(main(*sys.argv[1:]))
