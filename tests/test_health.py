import asyncio

import pytest
from fastapi.testclient import TestClient

from app import main
from app.core.config import Settings


class StubSession:
    def __init__(self, *, error: Exception | None = None, delay: float = 0) -> None:
        self.error = error
        self.delay = delay

    async def __aenter__(self) -> "StubSession":
        return self

    async def __aexit__(self, *args: object) -> None:
        return None

    async def execute(self, statement: object) -> None:
        await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error


class StubSessionFactory:
    def __init__(self, session: StubSession) -> None:
        self.session = session
        self.calls = 0

    def __call__(self) -> StubSession:
        self.calls += 1
        return self.session


def test_livez_returns_ok_without_touching_database(settings: Settings) -> None:
    application = main.create_app(settings)

    with TestClient(application) as client:
        session_factory = StubSessionFactory(StubSession(error=AssertionError("must not run")))
        application.state.session_factory = session_factory
        response = client.get("/livez")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert session_factory.calls == 0


def test_readyz_returns_ok_when_database_responds(settings: Settings) -> None:
    application = main.create_app(settings)

    with TestClient(application) as client:
        application.state.session_factory = StubSessionFactory(StubSession())
        response = client.get("/readyz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_readyz_returns_503_when_database_fails(settings: Settings) -> None:
    application = main.create_app(settings)

    with TestClient(application) as client:
        application.state.session_factory = StubSessionFactory(StubSession(error=OSError()))
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}


def test_readyz_times_out(
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(main, "READINESS_TIMEOUT_SECONDS", 0.05)
    application = main.create_app(settings)

    with TestClient(application) as client:
        application.state.session_factory = StubSessionFactory(StubSession(delay=0.2))
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}
