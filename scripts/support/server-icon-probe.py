"""Exercise the server icon contract in a disposable Compose project through Gateway.

Session proofs stay in the private temporary state file and never enter output.
Database assertions execute inside Servers against its own isolated test database.
The origin's volume belongs to this assertion and is retained after cleanup;
deleting persistent storage requires separate authorization.
"""

import asyncio
import json
import os
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4

GATEWAY = "http://gateway:8000"
OWNER = "00000000-0000-4000-8000-000000000265"
STATE = Path("/test-state/server-icons.json")


def prepare_compose(arguments):
    """Build an isolated fixture instead of retaining resolved Compose resources.

    ``docker compose config`` resolves network names using the source project's
    name. Removing only the top-level project name leaves those names pinned, so
    temporary projects can share a network and its DNS aliases. Clear each
    resolved network name so the temporary project name controls it, and reject
    external networks whose ownership and namespace cannot be isolated here.
    """
    source, target, infra_path, state_path, mapping_path = arguments
    infra = Path(infra_path)
    candidates = [infra.parent, infra.parent.parent.parent]
    workspace = next((root for root in candidates if (root / "discordia-users").is_dir()), None)
    if workspace is None:
        raise ValueError("Discordia workspace root not found")
    mapping = json.loads(Path(mapping_path).read_text()) if mapping_path else {}
    config = json.loads(Path(source).read_text())
    for volume in config.get("volumes", {}).values():
        if volume.get("external"):
            raise ValueError("Icon assertion refuses external volumes")
    for network in config.get("networks", {}).values():
        if network.get("external"):
            raise ValueError("Icon assertion refuses external networks")
        network.pop("name", None)
    for service in config["services"].values():
        for port in service.get("ports", []):
            port["published"] = "0"
            port["host_ip"] = "127.0.0.1"
        if "build" in service:
            declared_context = Path(service["build"]["context"])
            repository = declared_context.name
            if repository == "local-cdn":
                # CDN is an Infra directory, not an independent sibling repository.
                mapped_context = mapping.get(repository)
                context = Path(mapped_context) if mapped_context else declared_context
                if not context.is_absolute():
                    context = infra / context
            else:
                context = Path(mapping.get(repository, str(workspace / repository)))
                sibling = infra.parent / repository
                if repository not in mapping and sibling.is_dir():
                    context = sibling
            if not context.is_dir():
                raise ValueError(f"Missing build context: {repository}")
            service["build"]["context"] = str(context.resolve())
    services = config["services"]
    services["identity-echo"]["networks"]["default"]["aliases"] = ["communications", "communications-replica"]
    services["servers"]["depends_on"] = {"servers-migrations-test": {"condition": "service_completed_successfully"}, "cdn": {"condition": "service_healthy"}}
    credential = str(uuid4())
    for name in ("servers", "users"):
        environment = services[name]["environment"]
        for key in list(environment):
            if key.startswith("RABBITMQ_") and name == "servers":
                del environment[key]
        environment.update({
            "CLOUDINARY_CLOUD_NAME": "",
            "CLOUDINARY_API_KEY": "",
            "CLOUDINARY_API_SECRET": "",
            "CDN_UPLOAD_CREDENTIAL": credential,
        })
    services["servers"]["environment"].update({
        "CDN_UPLOAD_URL": "http://cdn:8000/upload",
        "CDN_PUBLIC_URL": "http://cdn:8000/server-icons",
    })
    # Users appends its own /upload and /avatars paths to credential-free base URLs.
    # The host port is filled in after the disposable origin starts, before Users.
    services["users"]["environment"].update({
        "CDN_UPLOAD_URL": "http://cdn:8000/",
        "CDN_PUBLIC_URL": "http://127.0.0.1/",
    })
    services["servers"]["volumes"].append({"type": "bind", "source": state_path, "target": "/test-state"})
    services["servers"]["environment"]["TEST_CDN_CREDENTIAL"] = credential
    services["cdn"] = {
        "build": {"context": services["cdn"]["build"]["context"], "dockerfile": "Dockerfile"},
        "environment": {"CDN_UPLOAD_CREDENTIAL": credential},
        "volumes": [{"type": "volume", "source": "icon-origin-data", "target": "/data/avatars"}],
        "ports": [{"target": 8000, "published": "0", "host_ip": "127.0.0.1", "protocol": "tcp"}],
        "healthcheck": {"test": ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=2).close()"], "interval": "1s", "timeout": "3s", "retries": 15},
    }
    config.setdefault("volumes", {})["icon-origin-data"] = {}
    config.pop("name", None)
    Path(target).write_text(json.dumps(config))


def set_public_origin_port(arguments):
    """Configure Users with this project's actual loopback port before it starts.

    Docker allocates the port so concurrent assertions and the development origin
    do not compete. Only the generated test configuration is rewritten; Servers
    keeps its separate internal public URL for the in-container image probe.
    """
    path, value = arguments
    port = int(value)
    if not 1 <= port <= 65535:
        raise ValueError("Invalid disposable image-origin port")
    config = json.loads(Path(path).read_text())
    config["services"]["users"]["environment"]["CDN_PUBLIC_URL"] = (
        f"http://127.0.0.1:{port}/"
    )
    Path(path).write_text(json.dumps(config))


def request(method, url, data=None, headers=None):
    operation = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(operation, timeout=10) as response:
            return response.status, response.read(), dict(response.headers)
    except urllib.error.HTTPError as failure:
        return failure.code, failure.read(), dict(failure.headers)


def json_request(method, path, body=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    status, content, _ = request(method, GATEWAY + path, None if body is None else json.dumps(body).encode(), headers)
    return status, json.loads(content) if content else None


def image():
    from PIL import Image

    with Image.new("RGB", (2, 2), (20, 40, 60)) as source, BytesIO() as buffer:
        source.save(buffer, format="PNG")
        return buffer.getvalue()


def multipart(token, request_id, content=None):
    boundary = "discordia-test-" + uuid4().hex
    chunks = []
    for name, value in [("name", "Icon study"), ("request_id", str(request_id))]:
        chunks.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
    if content is not None:
        chunks.extend([f'--{boundary}\r\nContent-Disposition: form-data; name="icon"; filename="icon.png"\r\nContent-Type: image/png\r\n\r\n'.encode(), content, b"\r\n"])
    chunks.append(f"--{boundary}--\r\n".encode())
    status, body, _ = request("POST", GATEWAY + "/api/v1/servers", b"".join(chunks),
                              {"Authorization": f"Bearer {token}", "Content-Type": f"multipart/form-data; boundary={boundary}"})
    return status, json.loads(body)


async def database_snapshot():
    sys.path.insert(0, "/app")
    from sqlalchemy import func, select
    from app.core.config import Settings
    from app.db.session import create_database_engine, create_session_factory
    from app.modules.community.models import Channel, CommunityOutbox, Membership, MembershipRole, Role, RolePermission, Server

    settings = Settings()
    if not settings.database.name.endswith("_test"):
        raise ValueError("Icon probe requires an isolated _test database")
    engine = create_database_engine(settings)
    try:
        async with create_session_factory(engine)() as session:
            return {model.__tablename__: await session.scalar(select(func.count()).select_from(model))
                    for model in (Server, Membership, MembershipRole, Role, RolePermission, Channel, CommunityOutbox)}
    finally:
        await engine.dispose()


def create_flow():
    status, login = json_request("POST", "/api/v1/users/sessions", {"email": "server-icons@example.test", "password": "correct horse battery staple", "refresh_token_delivery": "body"})
    assert status == 201, status
    token = login["access_token"]
    rid = uuid4()
    status, created = multipart(token, rid, image())
    assert status == 201, status
    before = asyncio.run(database_snapshot())
    status, replay = multipart(token, rid, image())
    assert status == 200, status
    assert replay["server"] == created["server"]
    assert sorted(replay["channels"], key=lambda channel: channel["id"]) == sorted(
        created["channels"], key=lambda channel: channel["id"]
    )
    assert asyncio.run(database_snapshot()) == before
    for with_multipart in [False, True]:
        if with_multipart:
            status, plain = multipart(token, uuid4())
        else:
            status, plain = json_request("POST", "/api/v1/servers", {"name": "No icon", "request_id": str(uuid4())}, token)
        assert status == 201 and plain["server"]["icon_url"] is None
    concurrent_id = uuid4()
    before_concurrent = asyncio.run(database_snapshot())
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(multipart, token, concurrent_id, image()) for _ in range(2)]
        responses = [future.result() for future in futures]
    assert sorted(result[0] for result in responses) == [200, 201]
    first, second = responses[0][1], responses[1][1]
    assert first["server"] == second["server"]
    assert sorted(first["channels"], key=lambda channel: channel["id"]) == sorted(
        second["channels"], key=lambda channel: channel["id"]
    )
    after_concurrent = asyncio.run(database_snapshot())
    # Two requests sharing one request id must leave exactly one server graph.
    # Servers stages two outbox rows per created server in that transaction: the
    # owner's servers.membership_changed.v1 projection for Notifications and the
    # servers.live_dispatch.v1 "server.joined" event for the creator's own
    # sockets (docs/contracts/realtime-gateway-v1.md). A third or fourth row
    # would mean the replay staged events for a server it did not create.
    expected = {"servers": 1, "memberships": 1, "roles": 1, "membership_roles": 1, "channels": 2, "community_outbox": 2}
    for table, delta in expected.items():
        actual = after_concurrent[table] - before_concurrent[table]
        assert actual == delta, f"{table}: expected +{delta}, observed +{actual}"
    before_invalid = asyncio.run(database_snapshot())
    assert multipart(token, uuid4(), b"corrupt")[0] == 422
    assert asyncio.run(database_snapshot()) == before_invalid
    state = {"token": token, "refresh": login["refresh_token"], "server": created["server"], "channels": created["channels"]}
    descriptor = os.open(STATE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w") as file:
        json.dump(state, file)
    read_flow(state)


def read_flow(state):
    server, token = state["server"], state["token"]
    status, listed = json_request("GET", "/api/v1/servers", token=token)
    assert status == 200
    assert next(item for item in listed["servers"] if item["id"] == server["id"])["icon_url"] == server["icon_url"]
    status, detail = json_request("GET", f'/api/v1/servers/{server["id"]}', token=token)
    assert status == 200 and detail["server"]["icon_url"] == server["icon_url"]
    assert {(item["name"], item["kind"]) for item in detail["channels"]} == {("general", "text"), ("general-voice", "voice")}
    status, content, headers = request("GET", server["icon_url"])
    assert status == 200 and content == image()
    assert headers["Content-Type"] == "image/png"
    assert "immutable" in headers["Cache-Control"]


def origin_flow():
    content = image()
    for prefix, public in [("server", "server-icons"), ("user", "avatars")]:
        name = f"{prefix}-{uuid4()}-{uuid4()}.png"
        url = f"http://cdn:8000/upload/{name}"
        headers = {"Content-Type": "image/png"}
        assert request("POST", url, content, headers)[0] == 401
        headers["X-Discordia-Cdn-Authorization"] = os.environ["TEST_CDN_CREDENTIAL"]
        assert request("POST", url, content, headers)[0] == 201
        assert request("POST", url, content, headers)[0] == 409
        assert request("GET", f"http://cdn:8000/{public}/{name}")[1] == content
    for path in ["/server-icons/../../etc/passwd", "/server-icons/%2e%2e/etc/passwd", "/avatars/server-invalid.png"]:
        assert request("GET", "http://cdn:8000" + path)[0] == 404


def main():
    mode = sys.argv[1]
    if mode == "prepare-compose":
        prepare_compose(sys.argv[2:])
        return
    if mode == "set-public-origin-port":
        set_public_origin_port(sys.argv[2:])
        return
    if mode == "create":
        create_flow()
    elif mode == "origin":
        origin_flow()
    else:
        state = json.loads(STATE.read_text())
        if mode == "read":
            read_flow(state)
        elif mode == "failure":
            before = asyncio.run(database_snapshot())
            status, _ = multipart(state["token"], uuid4(), image())
            assert status == 502, (
                f"Expected confirmed storage failure (502), received {status}; "
                "creation outcome is uncertain without a response from Servers"
            )
            assert asyncio.run(database_snapshot()) == before
        elif mode == "logout":
            status, _ = json_request("DELETE", "/api/v1/users/sessions/current", {"refresh_token": state["refresh"]}, state["token"])
            assert status == 204, status
            assert multipart(state["token"], uuid4(), image())[0] == 401
        else:
            raise ValueError("Unknown icon probe mode")
    print(f"Server icon probe: {mode} passed")


if __name__ == "__main__":
    main()
