import importlib
import sys
from unittest.mock import AsyncMock

import asyncpg
from fastapi.testclient import TestClient

from app.core import factory
from app.core.config import Settings


def test_importing_main_does_not_open_a_database_connection(monkeypatch) -> None:
    connect = AsyncMock(side_effect=AssertionError("imports must not connect"))
    monkeypatch.setattr(asyncpg, "connect", connect)
    sys.modules.pop("app.main", None)

    importlib.import_module("app.main")

    connect.assert_not_awaited()


def test_application_lifespan_disposes_its_engine(
    monkeypatch,
    settings: Settings,
) -> None:
    engine = AsyncMock()
    monkeypatch.setattr(factory, "create_database_engine", lambda _: engine)
    monkeypatch.setattr(factory, "create_session_factory", lambda _: object())
    application = factory.create_app(settings)

    with TestClient(application):
        pass

    engine.dispose.assert_awaited_once_with()
