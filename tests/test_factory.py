import importlib
import sys
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import asyncpg
import pytest
from fastapi.testclient import TestClient

from app.core import factory, logs
from app.core.config import (
    RabbitMqSettings,
    RecoveryPublisherSettings,
    RecoverySettings,
    SessionRevocationPublisherSettings,
    Settings,
    TwoFactorSettings,
)


def test_importing_main_does_not_open_a_database_connection(monkeypatch) -> None:
    connect = AsyncMock(side_effect=AssertionError("imports must not connect"))
    monkeypatch.setattr(asyncpg, "connect", connect)
    # The entrypoint configures process-wide logging; keep that out of the test run.
    monkeypatch.setattr(logs, "configure_logging", Mock())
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


def test_invalid_two_factor_key_fails_before_database_setup_without_exposure(
    monkeypatch,
    settings: Settings,
) -> None:
    submitted_key = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
    create_engine = Mock(side_effect=AssertionError("database setup must not start"))
    monkeypatch.setattr(factory, "create_database_engine", create_engine)
    invalid_settings = settings.model_copy(
        update={
            "two_factor": TwoFactorSettings(
                enabled=True,
                encryption_key_id="two-factor-key-v1",
                encryption_key=submitted_key,
            )
        }
    )
    application = factory.create_app(invalid_settings)

    with pytest.raises(ValueError) as caught, TestClient(application):
        pass

    assert submitted_key not in str(caught.value)
    assert submitted_key not in repr(caught.value)
    create_engine.assert_not_called()


def test_enabled_recovery_publisher_requires_broker_credentials_before_database_setup(
    monkeypatch,
    settings: Settings,
) -> None:
    create_engine = Mock(side_effect=AssertionError("database setup must not start"))
    monkeypatch.setattr(factory, "create_database_engine", create_engine)
    publisher_settings = settings.model_copy(
        update={
            "rabbitmq": RabbitMqSettings(),
            "recovery_publisher": RecoveryPublisherSettings(enabled=True),
        }
    )
    application = factory.create_app(publisher_settings)

    with pytest.raises(ValueError), TestClient(application):
        pass

    create_engine.assert_not_called()


def test_application_lifespan_starts_and_stops_enabled_recovery_publisher(
    monkeypatch,
    settings: Settings,
) -> None:
    engine = AsyncMock()
    event_publisher = Mock()
    event_publisher.close = AsyncMock()
    worker = Mock()
    worker.run = AsyncMock()
    monkeypatch.setattr(factory, "create_database_engine", lambda _: engine)
    monkeypatch.setattr(factory, "create_session_factory", lambda _: object())
    monkeypatch.setattr(factory, "RabbitMqIdentityEventPublisher", lambda _: event_publisher)
    monkeypatch.setattr(factory, "RecoveryPublisherWorker", Mock(return_value=worker))
    publisher_settings = settings.model_copy(
        update={
            "rabbitmq": RabbitMqSettings(
                host="rabbitmq",
                user="users",
                password="not-a-real-secret",
            ),
            "recovery_publisher": RecoveryPublisherSettings(enabled=True),
        }
    )
    application = factory.create_app(publisher_settings)

    with TestClient(application):
        assert application.state.recovery_publisher_worker is worker

    worker.run.assert_awaited_once_with()
    worker.stop.assert_called_once_with()
    event_publisher.close.assert_awaited_once_with()
    engine.dispose.assert_awaited_once_with()


def test_application_lifespan_starts_and_stops_session_revocation_publisher(
    monkeypatch,
    settings: Settings,
) -> None:
    engine = AsyncMock()
    event_publisher = Mock()
    event_publisher.close = AsyncMock()
    worker = Mock()
    worker.run = AsyncMock()
    monkeypatch.setattr(factory, "create_database_engine", lambda _: engine)
    monkeypatch.setattr(factory, "create_session_factory", lambda _: object())
    monkeypatch.setattr(factory, "RabbitMqIdentityEventPublisher", lambda _: event_publisher)
    monkeypatch.setattr(
        factory,
        "SessionRevocationPublisherWorker",
        Mock(return_value=worker),
    )
    publisher_settings = settings.model_copy(
        update={
            "rabbitmq": RabbitMqSettings(
                host="rabbitmq",
                user="users",
                password="not-a-real-secret",
            ),
            "session_revocation_publisher": SessionRevocationPublisherSettings(enabled=True),
        }
    )
    application = factory.create_app(publisher_settings)

    with TestClient(application):
        assert application.state.revocation_publisher_worker is worker

    worker.run.assert_awaited_once_with()
    worker.stop.assert_called_once_with()
    event_publisher.close.assert_awaited_once_with()
    engine.dispose.assert_awaited_once_with()
