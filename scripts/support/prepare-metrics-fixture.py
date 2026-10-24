"""Build a disposable acceptance stack from maintained test Compose and issue sources.

Only fixture-owned containers, database names and signing keys are used. Unchanged
repositories resolve from the common workspace; changed sibling issue worktrees
win. Optional external MongoDB support is for an already isolated compatible VM.
"""

import json
import os
import secrets
import sys
from pathlib import Path


def sources_and_isolation(model, infra, workspace, project):
    """Select current issue sources and avoid every pre-existing host port/image tag."""
    for name, service in model["services"].items():
        if "build" in service:
            original = Path(service["build"]["context"])
            repository = original.name
            if not original.is_relative_to(infra):
                candidate = infra.parent / repository
                original = candidate if candidate.is_dir() else workspace / repository
            service["build"]["context"] = str(original.resolve())
            service["image"] = f"{project}-{repository}:test"
        service.pop("ports", None)
        service.pop("container_name", None)
    if "datadog-emulator" in model["services"]:
        model["services"]["datadog-emulator"]["ports"] = [
            {"target": 8080, "published": "18007", "host_ip": "127.0.0.1"}
        ]
    model["services"]["gateway"]["depends_on"] = {
        name: {"condition": "service_healthy"}
        for name in ["users", "servers", "communications", "communications-replica"]
    }
    model["services"]["gateway"]["ports"] = [
        {"target": 8000, "published": "0", "host_ip": "127.0.0.1"}
    ]
    for name in ["users", "servers"]:
        service = model["services"][name]
        service.setdefault("volumes", []).append(
            {
                "type": "bind",
                "source": str(infra / "scripts/support"),
                "target": "/test-support",
                "read_only": True,
            }
        )
    model["services"]["servers"]["environment"]["INVITATIONS_LANDING_URL"] = (
        "http://localhost:5173/invite"
    )
    credential = secrets.token_urlsafe(32)
    model["services"]["gateway"]["environment"][
        "DISCORDIA_BACKEND_SERVICE_CREDENTIAL"
    ] = credential
    for name in ["users", "servers", "communications", "communications-replica"]:
        model["services"][name]["environment"]["GATEWAY_SERVICE_CREDENTIAL"] = (
            credential
        )
    model["services"]["users"]["environment"]["AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS"] = (
        '["http://localhost:5173"]'
    )
    for name in ["communications", "communications-replica"]:
        model["services"][name]["environment"]["SERVERS_BASE_URL"] = (
            "http://servers:8000"
        )


def external_mongo(model, infra, target):
    """Route an explicitly selected test VM while retaining real Mongo authentication."""
    host, port = target.rsplit(":", 1)
    if not 1 <= int(port) <= 65535:
        raise ValueError("Invalid external test MongoDB port")
    model["services"]["communications-db-test"] = {
        "image": "python:3.13.15-slim-bookworm",
        "command": ["python", "/proxy.py", host, port],
        "volumes": [
            {
                "type": "bind",
                "source": str(infra / "scripts/support/metrics-tcp-proxy.py"),
                "target": "/proxy.py",
                "read_only": True,
            }
        ],
        "healthcheck": {
            "test": [
                "CMD",
                "python",
                "-c",
                'import socket; socket.create_connection(("127.0.0.1",27017),2).close()',
            ],
            "interval": "2s",
            "timeout": "3s",
            "retries": 15,
        },
    }
    bootstrap = model["services"]["communications-db-bootstrap-test"]["environment"]
    bootstrap["MONGODB_REPLICA_SET_MEMBER_HOST"] = "127.0.0.1:27017"
    for name in [
        "communications",
        "communications-replica",
        "communications-migrations-test",
    ]:
        model["services"][name]["environment"]["MONGODB_DIRECT_CONNECTION"] = "true"


def main():
    base, output, infra_path, workspace_path, project = sys.argv[1:]
    model = json.loads(Path(base).read_text())
    infra, workspace = Path(infra_path), Path(workspace_path)
    sources_and_isolation(model, infra, workspace, project)
    target = os.getenv("METRICS_TEST_MONGO_PROXY_TARGET")
    if target:
        external_mongo(model, infra, target)
    selected = {
        "gateway",
        "users",
        "users-migrations",
        "users-db-test",
        "users-db-bootstrap-test",
        "servers",
        "servers-migrations-test",
        "servers-db-test",
        "servers-db-bootstrap-test",
        "communications",
        "communications-replica",
        "communications-migrations-test",
        "communications-db-test",
        "communications-db-bootstrap-test",
        "rabbitmq-test",
        "cdn",
        "datadog-emulator",
    }
    model["services"] = {
        name: value for name, value in model["services"].items() if name in selected
    }
    for service in model["services"].values():
        service["depends_on"] = {
            name: value
            for name, value in service.get("depends_on", {}).items()
            if name in selected
        }
    Path(output).write_text(json.dumps(model))


if __name__ == "__main__":
    main()
