import importlib
import sys
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import asyncpg
import pytest
from fastapi.testclient import TestClient

from app.core import factory
from app.core.config import RecoverySettings, Settings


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


def test_application_fails_closed_before_database_setup_when_signing_key_is_missing(
    monkeypatch,
    settings: Settings,
    tmp_path: Path,
) -> None:
    create_engine = AsyncMock(side_effect=AssertionError("database setup must not start"))
    monkeypatch.setattr(factory, "create_database_engine", create_engine)
    missing_key_settings = settings.model_copy(
        update={
            "auth": settings.auth.model_copy(
                update={"private_key_path": tmp_path / "missing-private.pem"}
            )
        }
    )
    application = factory.create_app(missing_key_settings)

    with pytest.raises(FileNotFoundError), TestClient(application):
        pass

    create_engine.assert_not_awaited()


def test_invalid_recovery_key_fails_before_database_setup_without_exposure(
    monkeypatch,
    settings: Settings,
) -> None:
    submitted_key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
    create_engine = Mock(side_effect=AssertionError("database setup must not start"))
    monkeypatch.setattr(factory, "create_database_engine", create_engine)
    invalid_recovery_settings = settings.model_copy(
        update={
            "recovery": RecoverySettings(
                enabled=True,
                envelope_key_id="recovery-key-v1",
                envelope_key=submitted_key,
            )
        }
    )
    application = factory.create_app(invalid_recovery_settings)

    with pytest.raises(ValueError) as caught, TestClient(application):
        pass

    assert submitted_key not in str(caught.value)
    assert submitted_key not in repr(caught.value)
    create_engine.assert_not_called()
