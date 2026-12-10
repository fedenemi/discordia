"""Isolate Infra's maintained full stack for Backoffice deletion acceptance.

Only generated configuration is changed. Real consumers and migrations remain
in place; names, ephemeral ports and temporary credentials prevent attachment to
an existing deployment. This fixture never reads the developer's .env file.
"""

import json
import sys
from pathlib import Path
from uuid import uuid4


def prepare(source: str, target: str, support: str, project: str) -> None:
    """Retain actual data owners, rejecting external resources before isolation."""
    config = json.loads(Path(source).read_text())
    for network in config.get("networks", {}).values():
        if network.get("external"):
            raise ValueError("External fixture networks are unsupported")
        network.pop("name", None)
    if any(volume.get("external") for volume in config.get("volumes", {}).values()):
        raise ValueError("External fixture volumes are unsupported")
    config.pop("name", None)
    config.pop("volumes", None)
    services = config["services"]
    for name in ("identity-echo", "channel-access-test", "messaging-probe"):
        services.pop(name, None)
    isolate_services(services, support, project)
    credential = str(uuid4())
    for name in ("users", "servers"):
        services[name]["environment"]["GATEWAY_SERVICE_CREDENTIAL"] = credential
    services["gateway"]["environment"]["DISCORDIA_BACKEND_SERVICE_CREDENTIAL"] = credential
    services["users"]["environment"]["AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS"] = '["http://localhost:5173"]'
    # Many concurrent local stacks make a fresh Erlang CLI exceed Infra's 3s
    # probe. Bound this disposable node's schedulers and allow its probe to start.
    services["rabbitmq-test"]["environment"].update({
        "RABBITMQ_SERVER_ADDITIONAL_ERL_ARGS": "+S 2:2",
        "RABBITMQ_CTL_ERL_ARGS": "+S 1:1",
    })
    services["rabbitmq-test"]["healthcheck"].update(timeout="10s", retries=30)
    Path(target).write_text(json.dumps(config))


def isolate_services(services: dict, support: str, project: str) -> None:
    """Use unique build tags and dynamic loopback ports, preserving owner workers."""
    for name, service in services.items():
        if "image" in service and service["image"].startswith("discordia-"):
            service["image"] = f"{project}-{service['image'].split(':')[0]}:test"
        for port in service.get("ports", []):
            port.update(published="0", host_ip="127.0.0.1")
        if name in ("communications", "communications-replica"):
            service["depends_on"].pop("channel-access-test", None)
            service["environment"]["SERVERS_BASE_URL"] = "http://servers:8000"
        if name in ("users", "servers", "communications", "communications-replica"):
            service.setdefault("volumes", []).append({
                "type": "bind", "source": support,
                "target": "/backoffice-tests", "read_only": True,
            })


if __name__ == "__main__":
    prepare(*sys.argv[1:])
