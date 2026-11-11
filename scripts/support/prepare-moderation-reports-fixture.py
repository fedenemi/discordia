"""Build an isolated DIS-373 acceptance stack from maintained test Compose.

The generated graph uses explicit compatible repository checkouts, project-owned
database volumes and no host data ports. It is disposable and never addresses the
normal development volumes.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


SERVICES = {
    "users-db-test",
    "users-db-bootstrap-test",
    "users-migrations",
    "users",
    "communications-db-test",
    "communications-db-bootstrap-test",
    "communications-migrations-test",
    "communications",
    "servers-db-test",
    "servers-db-bootstrap-test",
    "servers-migrations-test",
    "servers",
    "rabbitmq-test",
    "gateway",
}


def owner_for(service: str) -> str | None:
    if service in {"users", "users-migrations"}:
        return "users"
    if service == "gateway":
        return "gateway"
    if service in {"servers", "servers-migrations-test"}:
        return "servers"
    if service in {"communications", "communications-migrations-test"}:
        return "communications"
    return None


def persistent_database(service: dict, source: str, target: str) -> None:
    """Replace only the selected database tmpfs with a project-owned volume."""
    service["tmpfs"] = [
        item
        for item in service.get("tmpfs", [])
        if (item if isinstance(item, str) else item.get("target")) != target
    ]
    if not service["tmpfs"]:
        service.pop("tmpfs", None)
    service.setdefault("volumes", []).append(
        {"type": "volume", "source": source, "target": target}
    )


def main() -> None:
    if len(sys.argv) != 10:
        raise SystemExit(
            "usage: prepare-moderation-reports-fixture.py SOURCE TARGET INFRA "
            "STATE USERS GATEWAY SERVERS COMMUNICATIONS PROJECT"
        )
    source, target, infra, state, users, gateway, servers, communications, project = (
        sys.argv[1:]
    )
    infra_path = Path(infra).resolve()
    state_path = Path(state).resolve()
    repositories = {
        "users": Path(users).resolve(),
        "gateway": Path(gateway).resolve(),
        "servers": Path(servers).resolve(),
        "communications": Path(communications).resolve(),
    }
    for repository in repositories.values():
        if not (repository / "Dockerfile").is_file():
            raise SystemExit("a selected repository has no Dockerfile")

    model = json.loads(Path(source).read_text(encoding="utf-8"))
    model["services"] = {
        name: service
        for name, service in model["services"].items()
        if name in SERVICES
    }
    if set(model["services"]) != SERVICES:
        missing = sorted(SERVICES - set(model["services"]))
        raise SystemExit(f"the Infra test contract is missing: {', '.join(missing)}")
    model.pop("name", None)
    for network in model.get("networks", {}).values():
        network.pop("name", None)
    for volume in model.get("volumes", {}).values():
        volume.pop("name", None)

    for name, service in model["services"].items():
        service.pop("container_name", None)
        service.pop("ports", None)
        service["depends_on"] = {
            dependency: condition
            for dependency, condition in service.get("depends_on", {}).items()
            if dependency in SERVICES
        }
        owner = owner_for(name)
        if owner:
            service["image"] = f"{project}-{owner}:test"
            service["build"] = {
                "context": str(repositories[owner]),
                "dockerfile": "Dockerfile",
            }

    model.setdefault("volumes", {}).update(
        {
            "moderation_reports_postgres": {},
            "moderation_reports_mongodb": {},
            "moderation_reports_mongodb_config": {},
        }
    )
    persistent_database(
        model["services"]["servers-db-test"],
        "moderation_reports_postgres",
        "/var/lib/postgresql/data",
    )
    persistent_database(
        model["services"]["communications-db-test"],
        "moderation_reports_mongodb",
        "/data/db",
    )
    persistent_database(
        model["services"]["communications-db-test"],
        "moderation_reports_mongodb_config",
        "/data/configdb",
    )

    communications_service = model["services"]["communications"]
    communications_service["depends_on"] = {
        "communications-migrations-test": {
            "condition": "service_completed_successfully"
        },
        "rabbitmq-test": {"condition": "service_healthy"},
    }
    communications_service["environment"]["SERVERS_BASE_URL"] = (
        "http://servers:8000"
    )
    model["services"]["communications-db-bootstrap-test"]["environment"][
        "MONGODB_BOOTSTRAP_TIMEOUT_SECONDS"
    ] = "120"

    servers_service = model["services"]["servers"]
    servers_service["depends_on"] = {
        "servers-migrations-test": {"condition": "service_completed_successfully"},
        "rabbitmq-test": {"condition": "service_healthy"},
        "communications": {"condition": "service_healthy"},
    }
    servers_service["environment"]["COMMUNICATIONS_BASE_URL"] = (
        "http://communications:8000"
    )
    servers_service["environment"]["COMMUNICATIONS_TIMEOUT_SECONDS"] = "2"
    servers_service["environment"]["INVITATIONS_LANDING_URL"] = (
        "http://localhost:5173/invite"
    )

    users_service = model["services"]["users"]
    users_service.setdefault("volumes", []).extend(
        [
            {
                "type": "bind",
                "source": str(infra_path / "scripts/support"),
                "target": "/test-support",
                "read_only": True,
            },
            {
                "type": "bind",
                "source": str(state_path),
                "target": "/test-state",
            },
        ]
    )
    model["services"]["gateway"]["depends_on"] = {
        "users": {"condition": "service_healthy"},
        "servers": {"condition": "service_healthy"},
        "communications": {"condition": "service_healthy"},
    }

    Path(target).write_text(json.dumps(model), encoding="utf-8")


if __name__ == "__main__":
    main()
