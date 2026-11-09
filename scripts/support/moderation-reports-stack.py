"""Create a private disposable Compose graph for the DIS-372 contract probe."""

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


def main() -> None:
    if len(sys.argv) != 8:
        raise SystemExit(
            "usage: moderation-reports-stack.py SOURCE TARGET USERS GATEWAY "
            "SERVERS COMMUNICATIONS PROJECT"
        )
    source, target, users, gateway, servers, communications, project = sys.argv[1:]
    repositories = {
        "users": Path(users).resolve(),
        "gateway": Path(gateway).resolve(),
        "servers": Path(servers).resolve(),
        "communications": Path(communications).resolve(),
    }
    for repository in repositories.values():
        if not (repository / "Dockerfile").is_file():
            raise SystemExit("a selected repository has no Dockerfile")

    configuration = json.loads(Path(source).read_text())
    configuration["services"] = {
        name: value
        for name, value in configuration["services"].items()
        if name in SERVICES
    }
    if set(configuration["services"]) != SERVICES:
        raise SystemExit("the Infra test contract is missing a required service")
    configuration.pop("name", None)
    for network in configuration.get("networks", {}).values():
        network.pop("name", None)
    for volume in configuration.get("volumes", {}).values():
        volume.pop("name", None)

    for name, service in configuration["services"].items():
        service.pop("container_name", None)
        service["ports"] = [
            {**port, "host_ip": "127.0.0.1", "published": "0"}
            for port in service.get("ports", [])
            if name == "gateway" and port["target"] == 8000
        ]
        if not service["ports"]:
            service.pop("ports", None)
        owner = owner_for(name)
        if owner:
            service["image"] = f"{project}-{owner}:test"
            service["build"] = {
                "context": str(repositories[owner]),
                "dockerfile": "Dockerfile",
            }

    communications_service = configuration["services"]["communications"]
    communications_service["depends_on"] = {
        "communications-migrations-test": {
            "condition": "service_completed_successfully"
        },
        "rabbitmq-test": {"condition": "service_healthy"},
    }
    communications_service["environment"]["SERVERS_BASE_URL"] = "http://servers:8000"
    communications_service["networks"] = {
        "default": {"aliases": ["communications-replica"]}
    }
    configuration["services"]["communications-db-bootstrap-test"]["environment"][
        "MONGODB_BOOTSTRAP_TIMEOUT_SECONDS"
    ] = "120"

    servers_service = configuration["services"]["servers"]
    servers_service["depends_on"] = {
        "servers-migrations-test": {"condition": "service_completed_successfully"},
        "rabbitmq-test": {"condition": "service_healthy"},
        "communications": {"condition": "service_healthy"},
    }
    servers_service["environment"]["COMMUNICATIONS_BASE_URL"] = (
        "http://communications:8000"
    )
    Path(target).write_text(json.dumps(configuration))


def owner_for(service: str) -> str | None:
    if service in {"users", "users-migrations"}:
        return "users"
    if service in {"gateway"}:
        return "gateway"
    if service in {"servers", "servers-migrations-test"}:
        return "servers"
    if service in {"communications", "communications-migrations-test"}:
        return "communications"
    return None


if __name__ == "__main__":
    main()
