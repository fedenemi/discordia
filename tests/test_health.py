import asyncio

from fastapi.testclient import TestClient

from app.core import factory
from app.core.config import Settings


class StubAdmin:
    def __init__(self, *, error: Exception | None = None, delay: float = 0) -> None:
        self.error = error
        self.delay = delay
        self.calls = 0

    async def command(self, command: str) -> None:
        self.calls += 1
        assert command == "ping"
        await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error


class StubMongoClient:
    def __init__(self, admin: StubAdmin) -> None:
        self.admin = admin


def test_livez_returns_ok_without_touching_mongodb(settings: Settings) -> None:
    application = factory.create_app(settings)

    with TestClient(application) as client:
        admin = StubAdmin(error=AssertionError("must not run"))
        application.state.mongo_client = StubMongoClient(admin)
        response = client.get("/livez")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}
    assert admin.calls == 0


def test_readyz_returns_ok_when_mongodb_responds(settings: Settings) -> None:
    application = factory.create_app(settings)

    with TestClient(application) as client:
        application.state.mongo_client = StubMongoClient(StubAdmin())
        response = client.get("/readyz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_readyz_returns_503_when_mongodb_fails(settings: Settings) -> None:
    application = factory.create_app(settings)

    with TestClient(application) as client:
        application.state.mongo_client = StubMongoClient(StubAdmin(error=OSError()))
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}


def test_readyz_times_out(settings: Settings) -> None:
    application = factory.create_app(settings)

    with TestClient(application) as client:
        application.state.mongo_client = StubMongoClient(StubAdmin(delay=0.2))
        response = client.get("/readyz")

    assert response.status_code == 503
    assert response.json() == {"status": "unavailable"}
