"""Prove the Communications moderation event reaches real Servers exactly once.

The existing disposable runtime supplies Gateway-authenticated users, both
Communications instances, MongoDB, RabbitMQ, Servers and PostgreSQL. Credentials
remain in memory; retained evidence contains only content-free audit observations.
"""

import asyncio
import json
import runpy
import sys
from pathlib import Path
from uuid import uuid4

EVENT_TYPE = "communications.message_deleted_by_moderator.v1"
OWNER_ID = "00000000-0000-4000-8000-000000003051"
MEMBER_ID = "00000000-0000-4000-8000-000000003052"
REQUIRED_CREDENTIALS = (
    "USERS_DATABASE_ADMIN_PASSWORD",
    "USERS_DATABASE_MIGRATION_PASSWORD",
    "USERS_DATABASE_PASSWORD",
    "SERVERS_DATABASE_ADMIN_PASSWORD",
    "SERVERS_DATABASE_MIGRATION_PASSWORD",
    "SERVERS_DATABASE_PASSWORD",
    "NOTIFICATIONS_DATABASE_ADMIN_PASSWORD",
    "NOTIFICATIONS_DATABASE_MIGRATION_PASSWORD",
    "NOTIFICATIONS_DATABASE_PASSWORD",
    "COMMUNICATIONS_MONGODB_ADMIN_PASSWORD",
    "COMMUNICATIONS_MONGODB_MIGRATION_PASSWORD",
    "COMMUNICATIONS_MONGODB_PASSWORD",
    "RABBITMQ_PASSWORD",
    "INTERNAL_SERVICE_CREDENTIAL",
)
UNRELATED_SERVICES = {
    "mailpit",
    "notifications-db",
    "notifications-db-bootstrap",
    "notifications-migrations",
}


def test_credential(name):
    """Return the same disposable credential exported by the shell wrapper."""
    return f"moderation-audit-{name.lower()}-test-only"


def replace_private_credentials(path):
    """Make local-up validate the same isolated credentials used by Compose."""
    environment = Path(path).parent / "infra" / ".env"
    required = set(REQUIRED_CREDENTIALS)
    seen = set()
    output = []
    for line in environment.read_text().splitlines():
        name = line.split("=", 1)[0] if "=" in line else ""
        if name in required:
            output.append(f"{name}={test_credential(name)}")
            seen.add(name)
        else:
            output.append(line)
    output.extend(
        f"{name}={test_credential(name)}" for name in REQUIRED_CREDENTIALS if name not in seen
    )
    environment.write_text("\n".join(output) + "\n")


def replace_private_host_discovery(path):
    """Avoid a Windows LAN lookup that this container-only probe does not use."""
    network = Path(path).parent / "infra" / "scripts" / "support" / "local-network.py"
    content = network.read_text()
    marker = "\ndef read_settings(content):\n"
    override = '''

def isolated_test_host_ipv4():
    """Use a documentation-only address; this fixture never packages an APK."""
    return "192.0.2.1"


host_ipv4 = isolated_test_host_ipv4
'''
    if marker not in content:
        raise RuntimeError("Private Infra network helper has an unexpected shape")
    web_build = '    services["web"]["build"] = {"args": {"VITE_API_BASE_URL": gateway}}\n'
    if web_build not in content:
        raise RuntimeError("Private Infra Web network overlay has an unexpected shape")
    network.write_text(content.replace(marker, override + marker, 1).replace(web_build, "", 1))


def replace_private_mongodb_timeouts(path):
    """Give mongosh enough CPU time in this multi-service acceptance fixture."""
    bootstrap = Path(path).parent / "infra" / "database-init" / "mongodb" / "bootstrap-service.sh"
    content = bootstrap.read_text()
    service_probe = "  timeout 10s mongosh \\\n"
    if service_probe not in content:
        raise RuntimeError("Private MongoDB bootstrap helper has an unexpected shape")
    bootstrap.write_text(content.replace(service_probe, "  timeout 60s mongosh \\\n", 1))


def configure(path):
    """Reuse the private port allocator and mount this probe into Communications."""
    support = runpy.run_path(str(Path(__file__).with_name("settings-live-probe.py")))
    support["configure"](path)
    document = json.loads(Path(path).read_text())
    # A script mounted at / has / as sys.path[0]; the image installs app at /app.
    # Republish with the actual application serializer rather than a test envelope.
    document["services"]["communications"]["environment"]["PYTHONPATH"] = "/app"
    for service_name in UNRELATED_SERVICES:
        document["services"].pop(service_name)
    for service in document["services"].values():
        for service_name in UNRELATED_SERVICES | {"notifications"}:
            service.get("depends_on", {}).pop(service_name, None)
    document["services"]["notifications"] = {
        "image": "python:3.13-slim",
        "command": ["sleep", "infinity"],
    }
    document["services"]["web"] = {
        "image": "python:3.13-slim",
        "command": ["python", "-m", "http.server", "8080"],
        "healthcheck": {
            "test": [
                "CMD",
                "python",
                "-c",
                (
                    "import urllib.request; "
                    "urllib.request.urlopen('http://127.0.0.1:8080', timeout=1)"
                ),
            ],
            "interval": "2s",
            "timeout": "2s",
            "retries": 30,
        },
    }
    document["services"]["cdn"] = {
        "image": "python:3.13-slim",
        "command": ["python", "-m", "http.server", "8000"],
        "healthcheck": {
            "test": [
                "CMD",
                "python",
                "-c",
                (
                    "import urllib.request; "
                    "urllib.request.urlopen('http://127.0.0.1:8000', timeout=1)"
                ),
            ],
            "interval": "2s",
            "timeout": "2s",
            "retries": 30,
        },
    }
    document["services"]["rabbitmq"]["volumes"] = []
    document["services"]["rabbitmq"]["healthcheck"].update({"start_period": "300s", "retries": 30})
    mongo_healthcheck = document["services"]["communications-db"]["healthcheck"]
    mongo_healthcheck["test"][1] = mongo_healthcheck["test"][1].replace(
        "timeout 5s", "timeout 30s", 1
    )
    mongo_healthcheck.update({"timeout": "35s", "start_period": "300s", "retries": 30})
    document["services"]["communications-db-bootstrap"]["environment"][
        "MONGODB_BOOTSTRAP_TIMEOUT_SECONDS"
    ] = "300"
    for service_name in ("users-db", "servers-db"):
        healthcheck = document["services"][service_name]["healthcheck"]
        healthcheck["test"] = [
            "CMD-SHELL",
            'pg_isready --host 127.0.0.1 -U "$${POSTGRES_USER}" -d "$${POSTGRES_DB}"',
        ]
    for mount in document["services"]["communications"]["volumes"]:
        if mount.get("target") == "/settings-live-probe.py":
            mount["source"] = str(Path(__file__).resolve())
    Path(path).write_text(json.dumps(document))
    replace_private_credentials(path)
    replace_private_host_discovery(path)
    replace_private_mongodb_timeouts(path)


async def receive(socket):
    """Bound every WebSocket read so broker or routing failure remains visible."""
    async with asyncio.timeout(12):
        return json.loads(await socket.recv())


async def subscribed(socket, channel_id):
    """Wait for current Servers admission instead of assuming an open socket grants it."""
    await socket.send(json.dumps({"type": "subscribe", "channel_id": channel_id}))
    while True:
        frame = await receive(socket)
        if frame.get("type") == "subscribed" and frame.get("channel_id") == channel_id:
            return
        assert frame.get("type") != "error", "Channel subscription failed"


async def send_target(socket, server_id, channel_id):
    """Create one committed foreign message and return only its stable identifier."""
    await socket.send(
        json.dumps(
            {
                "type": "send_message",
                "server_id": server_id,
                "channel_id": channel_id,
                "client_message_id": str(uuid4()),
                "content": "private runtime deletion target",
            }
        )
    )
    while True:
        frame = await receive(socket)
        if frame.get("type") == "message_ack":
            return frame["message"]["id"]
        assert frame.get("type") != "error", "Message creation failed"


async def observe_created(socket, message_id):
    """Confirm the moderator process observed the same committed message."""
    while True:
        frame = await receive(socket)
        if frame.get("type") == "message_created" and frame["message"]["id"] == message_id:
            return


async def delete_target(socket, channel_id, message_id):
    """Request deletion through the authenticated owner and return its tombstone."""
    await socket.send(
        json.dumps(
            {
                "type": "delete_message",
                "channel_id": channel_id,
                "message_id": message_id,
            }
        )
    )
    while True:
        frame = await receive(socket)
        if frame.get("type") == "message_delete_ack":
            return frame["message"]
        assert frame.get("type") != "error", "Moderator deletion failed"


async def controller_barrier():
    """Keep both sockets open while the host verifies separate backend ownership."""
    Path("/test-state/settings-subscribed").touch()
    async with asyncio.timeout(20):
        while not Path("/test-state/settings-instances-verified").exists():
            await asyncio.sleep(0.1)


async def wait_for_audit(request, owner, server_id, message_id):
    """Read Servers repeatedly until the asynchronous audit fact is committed."""
    path = f"/api/v1/servers/{server_id}/moderation/audit?limit=100"
    for _ in range(100):
        page = await asyncio.to_thread(request, "GET", path, owner)
        matches = [entry for entry in page["entries"] if entry["message_id"] == message_id]
        if matches:
            return page, matches
        await asyncio.sleep(0.1)
    raise AssertionError("Moderator deletion did not reach Servers audit")


async def republish_original_event():
    """Republish the exact retained envelope to prove Servers-side deduplication."""
    from app.core.config import Settings
    from app.db.client import create_mongo_client
    from app.integrations.rabbitmq import RabbitMQEventPublisher
    from app.modules.messages.outbox import serialize_outbox_event

    settings = Settings()
    assert settings.rabbitmq is not None
    client = create_mongo_client(settings.mongodb)
    publisher = RabbitMQEventPublisher(settings.rabbitmq)
    try:
        database = client[settings.mongodb.name]
        documents = await database.message_outbox.find({"event_type": EVENT_TYPE}).to_list()
        assert len(documents) == 1
        body = serialize_outbox_event(documents[0])
        await publisher.publish(settings.rabbitmq.events_exchange, EVENT_TYPE, body)
        await publisher.publish(settings.rabbitmq.events_exchange, EVENT_TYPE, body)
        return str(documents[0]["_id"])
    finally:
        await publisher.close()
        await client.close()


async def verify():
    """Exercise commit, outbox delivery, command replay and broker redelivery end to end."""
    from websockets.asyncio.client import connect

    support = runpy.run_path("/test-support/settings-probe.py")
    request = support["request"]
    # Startup readiness proves service health, but concurrent image work can still
    # starve the first bounded password verification on small development hosts.
    await asyncio.sleep(10)
    owner, member, server_id = await asyncio.to_thread(support["bootstrap"])
    detail = await asyncio.to_thread(request, "GET", f"/api/v1/servers/{server_id}", member)
    channel_id = next(item["id"] for item in detail["channels"] if item["kind"] == "text")

    async with connect(
        "ws://gateway:8000/ws", additional_headers={"Authorization": f"Bearer {owner}"}
    ) as moderator:
        assert await receive(moderator) == {"type": "connected"}
        async with connect(
            "ws://gateway:8000/ws", subprotocols=["discordia.auth.v1", f"discordia.jwt.{member}"]
        ) as author:
            assert await receive(author) == {"type": "connected"}
            await asyncio.gather(
                subscribed(moderator, channel_id),
                subscribed(author, channel_id),
            )
            await controller_barrier()
            message_id = await send_target(author, server_id, channel_id)
            await observe_created(moderator, message_id)
            tombstone = await delete_target(moderator, channel_id, message_id)
            assert tombstone["content"] is None and tombstone["deleted_at"] is not None

            page, matches = await wait_for_audit(request, owner, server_id, message_id)
            assert page["server_id"] == server_id
            assert len(matches) == 1
            entry = matches[0]
            assert entry == {
                "id": entry["id"],
                "action": "message_deleted_by_moderator",
                "actor_user_id": OWNER_ID,
                "target_user_id": MEMBER_ID,
                "occurred_at": tombstone["deleted_at"],
                "channel_id": channel_id,
                "message_id": message_id,
            }

            event_id = await republish_original_event()
            await delete_target(moderator, channel_id, message_id)
            await asyncio.sleep(0.5)
            _, duplicate_matches = await wait_for_audit(request, owner, server_id, message_id)
            assert len(duplicate_matches) == 1

    Path("/test-state/settings-live-evidence.json").write_text(
        json.dumps(
            {
                "event_type": EVENT_TYPE,
                "event_id": event_id,
                "moderator_delete_committed": True,
                "servers_entry_count_after_redelivery": 1,
                "message_content_retained": False,
            },
            indent=2,
        )
    )
    print("Real Gateway, MongoDB, RabbitMQ and Servers moderation audit flow passed")


if __name__ == "__main__":
    if sys.argv[1] == "configure":
        configure(sys.argv[2])
    elif sys.argv[1] == "verify":
        asyncio.run(verify())
    else:
        raise SystemExit("Unknown moderation-audit runtime stage")
