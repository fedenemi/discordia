"""Construct lazy asynchronous MongoDB clients with bounded resource use."""

from collections.abc import Sequence
from typing import Any

from pymongo import AsyncMongoClient, monitoring
from pymongo.server_api import ServerApi

from app.core.config import MongoSettings


def _milliseconds(seconds: float) -> int:
    return max(1, int(seconds * 1000))


def create_mongo_client(
    settings: MongoSettings,
    *,
    timeout_cap_seconds: float | None = None,
    event_listeners: Sequence[monitoring.CommandListener] = (),
) -> AsyncMongoClient[dict[str, Any]]:
    """Create a lazy client whose credentials never appear in a connection URI.

    The caller owns the client and must await ``close``. Supplying a timeout cap
    creates a client suitable for a shorter, externally bounded probe.
    """
    cap = timeout_cap_seconds

    def capped(value: float) -> float:
        return min(value, cap) if cap is not None else value

    options: dict[str, Any] = {
        "username": settings.user,
        "password": settings.password.get_secret_value(),
        "authSource": settings.auth_source or settings.name,
        "directConnection": settings.direct_connection,
        "tls": settings.tls,
        "connect": False,
        "appname": "discordia-communications",
        "server_api": ServerApi("1"),
        "uuidRepresentation": "standard",
        "tz_aware": True,
        "serverSelectionTimeoutMS": _milliseconds(
            capped(settings.server_selection_timeout_seconds)
        ),
        "connectTimeoutMS": _milliseconds(capped(settings.connect_timeout_seconds)),
        "socketTimeoutMS": _milliseconds(capped(settings.socket_timeout_seconds)),
        "maxPoolSize": settings.max_pool_size,
        "waitQueueTimeoutMS": _milliseconds(capped(settings.wait_queue_timeout_seconds)),
    }
    if settings.replica_set is not None:
        options["replicaSet"] = settings.replica_set
    if event_listeners:
        options["event_listeners"] = list(event_listeners)

    return AsyncMongoClient(settings.host, port=settings.port, **options)
