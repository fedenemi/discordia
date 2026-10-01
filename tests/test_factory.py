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


def test_no_icon_provider_does_not_disable_application_startup(monkeypatch, settings):
    for name in (
        "CLOUDINARY_CLOUD_NAME",
        "CLOUDINARY_API_KEY",
        "CLOUDINARY_API_SECRET",
        "CDN_UPLOAD_URL",
        "CDN_PUBLIC_URL",
        "CDN_UPLOAD_CREDENTIAL",
    ):
        monkeypatch.delenv(name, raising=False)
    engine = AsyncMock()
    monkeypatch.setattr(factory, "create_database_engine", lambda _: engine)
    monkeypatch.setattr(factory, "create_session_factory", lambda _: object())
    application = factory.create_app(Settings(_env_file=None, database=settings.database))
    with TestClient(application) as client:
        assert client.get("/livez").status_code == 200
    engine.dispose.assert_awaited_once_with()
