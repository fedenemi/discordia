"""Own disposable fixture wiring and verify public profiles through real Gateway.

Only Users, Servers and Gateway answer tested APIs. Unrelated upstream DNS names
use the existing identity echo fixture and are never evidence of another owner.
Credentials, invitation tokens and responses remain in memory/private test files.
"""

import asyncio
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

BASE = "http://gateway:8000"
VIEWER = "00000000-0000-4000-8000-000000000243"
TARGET = "00000000-0000-4000-8000-000000000244"
OTHER = "00000000-0000-4000-8000-000000000245"
SUSPENDED = "00000000-0000-4000-8000-000000000246"
stage = "prepare"


def prepare(arguments):
    source, output, users, servers, gateway, project = arguments
    config = json.loads(Path(source).read_text())
    for network in config.get("networks", {}).values():
        if network.get("external"):
            raise ValueError("External test networks are unsupported")
        network.pop("name", None)
    if any(volume.get("external") for volume in config.get("volumes", {}).values()):
        raise ValueError("External test volumes are unsupported")
    names = {
        "users-db-test",
        "users-db-bootstrap-test",
        "users-migrations",
        "users",
        "servers-db-test",
        "servers-db-bootstrap-test",
        "servers-migrations-test",
        "servers",
        "gateway",
        "identity-echo",
    }
    services = {name: item for name, item in config["services"].items() if name in names}
    for name, service in services.items():
        service["ports"] = []
        service.pop("container_name", None)
        if "build" in service:
            owner = (
                "gateway"
                if name == "gateway"
                else "servers"
                if name.startswith("servers")
                else "users"
            )
            service["image"] = f"{project}-{owner}:test"
            service["build"]["context"] = {"users": users, "servers": servers, "gateway": gateway}[
                owner
            ]
    wire(services, users, project)
    config["services"] = services
    config.pop("name", None)
    config.pop("volumes", None)
    used = {
        item["source"] if isinstance(item, dict) else item
        for service in services.values()
        for item in service.get("secrets", [])
    }
    config["secrets"] = {
        name: value for name, value in config.get("secrets", {}).items() if name in used
    }
    Path(output).write_text(json.dumps(config))


def wire(services, users, project):
    credential = str(uuid4())
    for owner in ("users", "servers"):
        environment = services[owner]["environment"]
        for key in list(environment):
            if key.startswith(("RABBITMQ_", "CDN_", "CLOUDINARY_", "DATADOG_")):
                del environment[key]
        environment["GATEWAY_SERVICE_CREDENTIAL"] = credential
    for key in (
        "SESSION_REVOCATION_PUBLISHER_ENABLED",
        "RECOVERY_PUBLISHER_ENABLED",
        "RECOVERY_ENABLED",
    ):
        services["users"]["environment"][key] = "false"
    services["servers"]["environment"]["INVITATIONS_LANDING_URL"] = "http://localhost:5173/invite"
    services["servers"]["depends_on"] = {
        "servers-migrations-test": {"condition": "service_completed_successfully"}
    }
    services["gateway"]["environment"]["DISCORDIA_BACKEND_SERVICE_CREDENTIAL"] = credential
    services["gateway"]["depends_on"] = {
        name: {"condition": "service_healthy"} for name in ("users", "servers", "identity-echo")
    }
    services["users"].setdefault("volumes", []).append(
        {
            "type": "bind",
            "source": str(Path(users) / "tests/integration"),
            "target": "/public-profile-tests",
            "read_only": True,
        }
    )
    services["identity-echo"]["image"] = f"{project}-users:test"
    services["identity-echo"]["networks"]["default"]["aliases"] = [
        "communications",
        "communications-replica",
        "notifications",
        "cdn",
    ]


async def request(client, method, path, account=None, payload=None, expected=200, extra=None):
    headers = {"Authorization": f"Bearer {account['access_token']}"} if account else {}
    headers.update(extra or {})
    response = await client.request(method, BASE + path, headers=headers, json=payload)
    assert response.status_code == expected, "Unexpected status at current fixed stage"
    return response


async def login(client, email):
    return (
        await request(
            client,
            "POST",
            "/api/v1/users/sessions",
            payload={
                "email": email,
                "password": "public-profile-test-only-password",
                "refresh_token_delivery": "body",
            },
            expected=201,
        )
    ).json()


async def community(client, owner, name, member=None):
    created = (
        await request(
            client,
            "POST",
            "/api/v1/servers",
            owner,
            {"name": name, "request_id": str(uuid4())},
            201,
        )
    ).json()["server"]
    if member:
        invitation = (
            await request(
                client, "POST", f"/api/v1/servers/{created['id']}/invitations", owner, {}, 201
            )
        ).json()
        token = parse_qs(urlsplit(invitation["invite_url"]).fragment)["token"][0]
        joined = (
            await request(
                client, "POST", "/api/v1/servers/invitations/redeem", member, {"token": token}, 201
            )
        ).json()
        return created["id"], token, joined["membership_id"]
    return created["id"], None, None


async def verify():
    import httpx

    global stage
    async with httpx.AsyncClient(timeout=15) as client:
        stage = "real sessions"
        viewer, target, other = [
            await login(client, email)
            for email in ("viewer@example.test", "target@example.test", "other@example.test")
        ]
        stage = "public allowlist and authentication"
        path = f"/api/v1/users/{TARGET}/profile"
        public = await request(client, "GET", path, viewer)
        assert public.json() == {
            "user_id": TARGET,
            "name": "Public target",
            "avatar": "https://images.example.test/target.png",
            "description": "Public target biography",
        }
        assert public.headers["cache-control"] == "no-store"
        await request(client, "GET", path, expected=401, extra={"X-Discordia-User-Id": VIEWER})
        await request(
            client,
            "GET",
            f"/api/v1/servers/mutual/{TARGET}",
            expected=401,
            extra={"X-Discordia-User-Id": VIEWER},
        )
        stage = "real common membership and forged identity"
        shared, token, old_membership = await community(client, viewer, "Shared", target)
        await community(client, viewer, "Viewer only")
        other_shared, _, _ = await community(client, other, "Other shared", target)
        mutual = await request(client, "GET", f"/api/v1/servers/mutual/{TARGET}", viewer)
        assert mutual.json() == {
            "servers": [{"id": shared, "name": "Shared", "icon_url": None}],
            "next_cursor": None,
        }
        assert mutual.headers["cache-control"] == "no-store"
        forged = await request(
            client,
            "GET",
            f"/api/v1/servers/mutual/{TARGET}",
            other,
            extra={"X-Discordia-User-Id": VIEWER},
        )
        assert [item["id"] for item in forged.json()["servers"]] == [other_shared]
        assert (
            await request(client, "GET", f"/api/v1/servers/mutual/{uuid4()}", viewer)
        ).json() == {"servers": [], "next_cursor": None}
        stage = "departure and fresh rejoin"
        await request(
            client,
            "DELETE",
            f"/api/v1/servers/{shared}/membership/{old_membership}",
            target,
            expected=204,
        )
        assert (await request(client, "GET", f"/api/v1/servers/mutual/{TARGET}", viewer)).json()[
            "servers"
        ] == []
        rejoined = (
            await request(
                client, "POST", "/api/v1/servers/invitations/redeem", target, {"token": token}, 201
            )
        ).json()
        assert rejoined["membership_id"] != old_membership
        assert [
            row["id"]
            for row in (
                await request(client, "GET", f"/api/v1/servers/mutual/{TARGET}", viewer)
            ).json()["servers"]
        ] == [shared]
        stage = "suspended and absent targets"
        await request(
            client, "POST", f"/api/v1/users/admin/{TARGET}/suspensions", viewer, expected=204
        )
        denied = await request(client, "GET", path, viewer, expected=404)
        missing = await request(
            client, "GET", f"/api/v1/users/{uuid4()}/profile", viewer, expected=404
        )
        assert denied.json() == missing.json() and denied.headers["cache-control"] == "no-store"
        await request(client, "GET", f"/api/v1/users/{SUSPENDED}/profile", viewer, expected=404)
        stage = "logout"
        await request(
            client,
            "DELETE",
            "/api/v1/users/sessions/current",
            payload={"refresh_token": viewer["refresh_token"]},
            expected=204,
        )
        await request(client, "GET", path, viewer, expected=401)
    print(
        "Public profile runtime cases passed: minimal fields, authentication, forged identity, "
        "mutual membership, departure/rejoin, suspended/absent targets and logout."
    )


if __name__ == "__main__":
    try:
        prepare(sys.argv[2:]) if sys.argv[1] == "prepare" else asyncio.run(verify())
    except Exception as error:
        print(
            f"Public profile fixture failed during {stage} ({type(error).__name__})",
            file=sys.stderr,
        )
        raise SystemExit(1) from None
