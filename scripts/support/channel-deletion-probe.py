"""Exercise the real local Servers HTTP boundary and Communications MongoDB state.

This file is mounted only in the disposable Compose assertion. Direct trusted headers
are test fixtures; production clients must enter through Gateway and session checks.
"""

import asyncio
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from uuid import UUID, uuid4

sys.path.insert(0, "/app")


OWNER = "00000000-0000-4000-8000-000000000061"
OUTSIDER = "00000000-0000-4000-8000-000000000062"
BASE_URL = "http://127.0.0.1:8000/api/v1/servers"


def request(method, path, user_id, body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    operation = urllib.request.Request(
        BASE_URL + path,
        data=data,
        method=method,
        headers={"X-Discordia-User-Id": user_id, "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(operation, timeout=5) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as failure:
        return failure.code, json.load(failure)


def http_probe(mode):
    if mode == "create":
        status, response = request(
            "POST", "", OWNER, {"name": "Deletion study", "request_id": str(uuid4())}
        )
        assert status == 201, (status, response)
        channel = next(item for item in response["channels"] if item["kind"] == "text")
        print(
            json.dumps(
                {
                    "server_id": response["server"]["id"],
                    "channel_id": channel["id"],
                    "membership_id": response["server"]["owner_membership_id"],
                }
            )
        )
        return
    server_id = os.environ["TEST_SERVER_ID"]
    channel_id = os.environ["TEST_CHANNEL_ID"]
    path = f"/{server_id}/channels/{channel_id}"
    if mode == "deny":
        status, _ = request("DELETE", path, OUTSIDER, {"confirm_channel_name": "general"})
        assert status in (403, 404), status
        status, _ = request("DELETE", path, OWNER, {"confirm_channel_name": "wrong"})
        assert status == 409, status
    elif mode == "delete":
        status, response = request(
            "DELETE", path, OWNER, {"confirm_channel_name": "general"}
        )
        assert status == 200, (status, response)
        assert response["channel_id"] == channel_id
    else:
        raise ValueError(mode)


async def mongo_probe(mode):
    from bson.int64 import Int64

    from app.core.config import Settings
    from app.db.client import create_mongo_client

    settings = Settings()
    client = create_mongo_client(settings.mongodb)
    database = client.get_database(settings.mongodb.name)
    server_id = UUID(os.environ["TEST_SERVER_ID"])
    channel_id = UUID(os.environ["TEST_CHANNEL_ID"])
    try:
        if mode == "seed-message":
            now = datetime.now(timezone.utc)
            await database.channel_streams.insert_one(
                {
                    "_id": channel_id,
                    "server_id": server_id,
                    "last_sequence": Int64(1),
                    "last_message_at": now,
                    "created_at": now,
                    "deleted_at": None,
                    "deletion_event_id": None,
                    "history_purged_at": None,
                    "purge_event_id": None,
                }
            )
            await database.messages.insert_one(
                {
                    "_id": uuid4(),
                    "server_id": server_id,
                    "channel_id": channel_id,
                    "author_id": UUID(OWNER),
                    "client_message_id": uuid4(),
                    "sequence": Int64(1),
                    "content": "Delete this real message",
                    "created_at": now,
                }
            )
        elif mode == "check-message":
            stream = await database.channel_streams.find_one({"_id": channel_id})
            message_count = await database.messages.count_documents({"channel_id": channel_id})
            assert stream is not None
            print(
                json.dumps(
                    {
                        "fenced": stream["deleted_at"] is not None,
                        "purged": stream["history_purged_at"] is not None,
                        "messages": message_count,
                    }
                )
            )
        else:
            raise ValueError(mode)
    finally:
        await client.close()


if __name__ == "__main__":
    action = sys.argv[1]
    if action in {"create", "deny", "delete"}:
        http_probe(action)
    else:
        asyncio.run(mongo_probe(action))
