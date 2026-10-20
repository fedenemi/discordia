"""Assert owner deletion through Gateway and inspect only disposable fixture data.

Commands use real sessions. Database access seeds fixtures and checks each
owner's persisted purge evidence; no business operation crosses a database
ownership boundary. Credentials stay in memory or a private temporary file.
"""

import asyncio
import importlib.util
import json
import os
import secrets
import subprocess
import sys
import time
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID, uuid4

spec = importlib.util.spec_from_file_location(
    "catalog", Path(__file__).with_name("role-catalog-probe.py")
)
catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog)
request = catalog.request
STATE = Path("/test-state/owner-deletion.json")
OWNER = UUID("00000000-0000-4000-8000-000000000310")
MEMBER = UUID("00000000-0000-4000-8000-000000000311")


def prepare(arguments):
    """Derive a separate stack without attaching existing names, data or ports."""
    source, target, repository, state, project, infra = arguments
    config = json.loads(Path(source).read_text())
    for network in config.get("networks", {}).values():
        assert not network.get("external"), "External network rejected"
        network.pop("name", None)
    assert not any(v.get("external") for v in config.get("volumes", {}).values())
    config.pop("name", None)
    config.pop("volumes", None)
    services = config["services"]
    for name in ("identity-echo", "channel-access-test", "messaging-probe"):
        services.pop(name, None)
    credential = secrets.token_hex(32)
    for name, service in services.items():
        isolate_service(name, service, repository, project)
    services["servers"]["volumes"] = probe_mounts(repository, state)
    for name in ("communications", "communications-replica"):
        services[name]["volumes"] = probe_mounts(repository, state)
        services[name]["depends_on"].pop("channel-access-test", None)
        services[name]["environment"]["SERVERS_BASE_URL"] = "http://servers:8000"
    for name in ("users", "servers", "communications", "communications-replica"):
        services[name]["environment"]["GATEWAY_SERVICE_CREDENTIAL"] = credential
    services["notifications"]["environment"].update(
        GATEWAY_SERVICE_AUTH_ENABLED="true", GATEWAY_SERVICE_AUTH_CREDENTIAL=credential
    )
    services["gateway"]["environment"]["DISCORDIA_BACKEND_SERVICE_CREDENTIAL"] = credential
    Path(target).write_text(json.dumps(config))
    for owner in ("servers", "users", "gateway", "communications", "notifications"):
        context = services[owner]["build"]["context"]
        revision = subprocess.check_output(
            ["git", "-C", context, "rev-parse", "HEAD"], text=True
        ).strip()
        print(f"{owner}: {revision}; context: {context}")
    revision = subprocess.check_output(["git", "-C", infra, "rev-parse", "HEAD"], text=True).strip()
    print(f"infra: {revision}")


def isolate_service(name, service, repository, project):
    """Require ephemeral databases and unique build tags for every derived service."""
    assert not service.get("container_name"), "Shared container name rejected"
    for port in service.get("ports", []):
        port.update(published="0", host_ip="127.0.0.1")
    if "build" in service:
        owner = next(
            (
                owner
                for owner in (
                    "users",
                    "servers",
                    "communications",
                    "notifications",
                    "gateway",
                    "cdn",
                )
                if name.startswith(owner)
            ),
            None,
        )
        assert owner is not None
        service["image"] = f"{project}-{owner}:test"
        if owner == "servers":
            service["build"]["context"] = repository
    if name.endswith("-db-test"):
        assert service.get("tmpfs"), "Database must use disposable memory storage"
        assert all(
            v.get("read_only") and v["type"] == "bind" for v in service.get("volumes", [])
        ), "Writable database host mount rejected"


def probe_mounts(repository, state):
    return [
        {
            "type": "bind",
            "source": str(Path(repository) / "scripts/support"),
            "target": "/test-support",
            "read_only": True,
        },
        {"type": "bind", "source": state, "target": "/test-state"},
    ]


def save(state):
    with open(STATE, "w", opener=lambda path, flags: os.open(path, flags, 0o600)) as output:
        json.dump(state, output)


def result(operation, expected):
    status, body, headers = operation
    assert status == expected, f"Unexpected Gateway status: {status}; expected {expected}"
    assert headers.get("Cache-Control") == "no-store", "Cacheable deletion result"
    return body


def bootstrap():
    """Create two communities and retain real sessions without exposing their tokens."""
    state = {}
    for actor in ("owner", "member", "staff"):
        status, body, _ = request(
            "POST",
            "/api/v1/users/sessions",
            {
                "email": f"delete-{actor}@example.test",
                "password": "owner-deletion-test-only-password",
                "refresh_token_delivery": "body",
            },
        )
        assert status == 201, "Fixture session failed"
        state[actor] = body["access_token"]
    state["request_id"] = str(uuid4())
    for name, key in (("Owner deletion fixture", "server"), ("Retained neighbor", "neighbor")):
        status, body, _ = request(
            "POST",
            "/api/v1/servers",
            {"name": name, "request_id": state["request_id"] if key == "server" else str(uuid4())},
            state["owner"],
        )
        assert status == 201, "Fixture server creation failed"
        state[key] = body["server"]["id"]
        state[key + "_channel"] = next(c["id"] for c in body["channels"] if c["kind"] == "text")
        state[key + "_membership"] = body["server"]["owner_membership_id"]
    save(state)


async def server_fixtures():
    """Add a current non-owner and inspect server-owned committed terminal state."""
    sys.path.insert(0, "/app")
    from sqlalchemy import delete

    from app.core.config import Settings
    from app.db.session import create_database_engine, create_session_factory
    from app.modules.community.models import Membership, MembershipRole

    state = json.loads(STATE.read_text())
    engine = create_database_engine(Settings())
    try:
        async with create_session_factory(engine).begin() as session:
            session.add(Membership(server_id=UUID(state["server"]), user_id=MEMBER))
            await session.execute(
                delete(MembershipRole).where(
                    MembershipRole.membership_id == UUID(state["server_membership"])
                )
            )
    finally:
        await engine.dispose()


def denials():
    """Check Gateway sessions, header replacement and explicit confirmation failures."""
    s = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{s['server']}/deletion"
    assert request("POST", path, {"confirm_server_name": "Owner deletion fixture"})[0] == 401
    for actor, expected in (("member", 403), ("staff", 404)):
        result(
            request(
                "POST",
                path,
                {"confirm_server_name": "wrong"},
                s[actor],
                {"X-Discordia-User-Id": str(OWNER), "X-Discordia-Is-Staff": "true"},
            ),
            expected,
        )
    result(request("POST", path, {}, s["owner"]), 422)
    result(request("POST", path, {"confirm_server_name": "wrong"}, s["owner"]), 409)
    assert request("GET", f"/api/v1/servers/{s['server']}", token=s["owner"])[0] == 200


def accept():
    """Require local acceptance during broker outage and stable requester replay."""
    s = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{s['server']}/deletion"
    operation = result(
        request("POST", path, {"confirm_server_name": " Owner deletion fixture "}, s["owner"]), 202
    )
    assert operation["status"] == "pending" and operation["completed_at"] is None
    assert isinstance(operation["access_version"], str)
    assert (
        result(
            request("POST", path, {"confirm_server_name": "Owner deletion fixture"}, s["owner"]),
            202,
        )
        == operation
    )
    assert result(request("GET", path, token=s["owner"]), 200) == operation
    assert result(request("GET", path, token=s["staff"]), 200) == operation
    result(request("GET", path, token=s["member"]), 404)
    result(request("POST", path, {"confirm_server_name": "wrong"}, s["member"]), 404)
    assert request("GET", f"/api/v1/servers/{s['server']}", token=s["owner"])[0] == 404
    assert (
        request(
            "POST",
            "/api/v1/servers",
            {"name": "Owner deletion fixture", "request_id": s["request_id"]},
            s["owner"],
        )[0]
        == 410
    )
    assert request("GET", f"/api/v1/servers/{s['neighbor']}", token=s["owner"])[0] == 200
    s["operation"] = operation
    save(s)


async def server_snapshot(completed):
    """Assert the exact local graph purge and stable correlated receipt state."""
    sys.path.insert(0, "/app")
    from sqlalchemy import func, select

    from app.core.config import Settings
    from app.db.session import create_database_engine, create_session_factory
    from app.modules.community.models import (
        Category,
        Channel,
        CommunityOutbox,
        Invitation,
        Membership,
        MembershipRole,
        OwnershipTransfer,
        Role,
        Server,
        ServerBan,
        ServerDeletion,
    )

    s = json.loads(STATE.read_text())
    server_id = UUID(s["server"])
    engine = create_database_engine(Settings())
    try:
        async with create_session_factory(engine)() as session:
            for model in (
                Category,
                Channel,
                Invitation,
                Membership,
                MembershipRole,
                OwnershipTransfer,
                Role,
                ServerBan,
            ):
                assert (
                    await session.scalar(
                        select(func.count()).select_from(model).where(model.server_id == server_id)
                    )
                    == 0
                ), "Owned graph remained"
            root = await session.get(Server, server_id)
            assert (
                root.deleted_at
                and root.owner_membership_id is None
                and root.default_role_id is None
            )
            operation = await session.get(ServerDeletion, server_id)
            assert str(operation.deletion_event_id) == s["operation"]["deletion_event_id"]
            events = (
                await session.scalars(
                    select(CommunityOutbox).where(CommunityOutbox.server_id == server_id)
                )
            ).all()
            assert len(events) == 1 and events[0].id == operation.deletion_event_id
            if completed:
                assert (
                    operation.completed_at
                    and operation.communications_acknowledged_at
                    and operation.notifications_acknowledged_at
                )
            else:
                assert operation.completed_at is None and events[0].published_at is None
    finally:
        await engine.dispose()


def recover():
    """Poll read-only progress; only both receipts permit displaying completed purge."""
    s = json.loads(STATE.read_text())
    path = f"/api/v1/servers/{s['server']}/deletion"
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        operation = result(request("GET", path, token=s["owner"]), 200)
        assert operation["deletion_event_id"] == s["operation"]["deletion_event_id"]
        if operation["status"] == "completed":
            assert operation["completed_at"]
            assert (
                result(
                    request(
                        "POST", path, {"confirm_server_name": "Owner deletion fixture"}, s["owner"]
                    ),
                    202,
                )
                == operation
            )
            return
        time.sleep(0.5)
    raise AssertionError("Both consumer receipts did not arrive")


async def mongo(mode):
    """Seed/check each fixture in Communications; never delete another owner's data."""
    sys.path.insert(0, "/app")
    from app.db.client import create_mongo_client
    from bson.int64 import Int64

    from app.core.config import Settings

    s = json.loads(STATE.read_text())
    settings = Settings()
    client = create_mongo_client(settings.mongodb)
    database = client.get_database(settings.mongodb.name)
    try:
        for key in ("server", "neighbor"):
            server_id, channel_id = UUID(s[key]), UUID(s[key + "_channel"])
            if mode == "seed":
                now = datetime.now(UTC)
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
                        "author_id": OWNER,
                        "client_message_id": uuid4(),
                        "sequence": Int64(1),
                        "content": "Disposable purge fixture",
                        "created_at": now,
                    }
                )
            else:
                expected = 0 if key == "server" else 1
                assert await database.messages.count_documents({"server_id": server_id}) == expected
                assert (
                    await database.channel_streams.count_documents({"server_id": server_id})
                    == expected
                )
                if key == "server":
                    fence = await database.server_streams.find_one({"_id": server_id})
                    assert (
                        fence
                        and fence["history_purged_at"]
                        and str(fence["deletion_event_id"]) == s["operation"]["deletion_event_id"]
                    )
    finally:
        await client.close()


def notification_sql(mode):
    """Produce fixture-only SQL; normal runtime commands always enter through Gateway."""
    s = json.loads(STATE.read_text())
    if mode == "seed":
        for key in ("server", "neighbor"):
            sid, cid, mid = s[key], s[key + "_channel"], s[key + "_membership"]
            print(
                "INSERT INTO channel_activity"
                "(channel_id,server_id,latest_message_sequence,latest_message_at) "
                f"VALUES ('{cid}','{sid}',1,now());"
            )
            print(
                "INSERT INTO membership_read_scopes"
                "(membership_id,server_id,user_id,access_version,changed_at) "
                f"VALUES ('{mid}','{sid}','{OWNER}',1,now()) ON CONFLICT DO NOTHING;"
            )
            print(
                "INSERT INTO channel_reads"
                "(membership_id,channel_id,server_id,read_sequence,read_at) "
                f"VALUES ('{mid}','{cid}','{sid}',1,now());"
            )
    else:
        sid, neighbor = s["server"], s["neighbor"]
        print(
            "SELECT json_build_object('remaining', "
            f"(SELECT count(*) FROM channel_activity WHERE server_id='{sid}') + "
            f"(SELECT count(*) FROM membership_read_scopes WHERE server_id='{sid}') + "
            f"(SELECT count(*) FROM channel_reads WHERE server_id='{sid}'), "
            f"'neighbor', (SELECT count(*) FROM channel_activity WHERE server_id='{neighbor}'), "
            f"'source', (SELECT source_event_id FROM server_deletions WHERE server_id='{sid}'));"
        )


if __name__ == "__main__":
    action = sys.argv[1]
    if action == "prepare":
        prepare(sys.argv[2:])
    elif action == "bootstrap":
        bootstrap()
    elif action == "fixtures":
        asyncio.run(server_fixtures())
    elif action == "denials":
        denials()
    elif action == "accept":
        accept()
    elif action == "pending":
        asyncio.run(server_snapshot(False))
    elif action == "recover":
        recover()
    elif action == "completed":
        asyncio.run(server_snapshot(True))
    elif action == "mongo":
        asyncio.run(mongo(sys.argv[2]))
    elif action == "notification-sql":
        notification_sql(sys.argv[2])
    elif action == "assert-notifications":
        evidence = json.load(sys.stdin)
        state = json.loads(STATE.read_text())
        assert evidence == {
            "remaining": 0,
            "neighbor": 1,
            "source": state["operation"]["deletion_event_id"],
        }
    else:
        raise ValueError("Unknown owner deletion probe action")
