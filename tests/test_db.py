from unittest.mock import AsyncMock, MagicMock

from bson.codec_options import UuidRepresentation
from fastapi.testclient import TestClient
from pymongo import AsyncMongoClient, ReadPreference

from app.core import factory
from app.core.config import Settings
from app.db.client import create_mongo_client


async def test_client_creation_is_lazy_bounded_and_hides_credentials(
    settings: Settings,
) -> None:
    client = create_mongo_client(settings.mongodb, timeout_cap_seconds=0.025)

    try:
        assert isinstance(client, AsyncMongoClient)
        assert client.options.replica_set_name == settings.mongodb.replica_set
        assert client.options.direct_connection is True
        assert client.options.server_selection_timeout == 0.025
        assert client.options.pool_options.connect_timeout == 0.025
        assert client.options.pool_options.socket_timeout == 0.025
        assert client.options.pool_options.wait_queue_timeout == 0.025
        assert client.options.pool_options.max_pool_size == 5
        assert client.codec_options.tz_aware is True
        assert client.codec_options.uuid_representation == UuidRepresentation.STANDARD
        assert settings.mongodb.password.get_secret_value() not in repr(client)
    finally:
        await client.close()


class StubLifespanClient:
    def __init__(self) -> None:
        self.close = AsyncMock()
        self.database = MagicMock()
        self.database_call: dict[str, object] | None = None

    def get_database(self, name: str, **kwargs: object) -> object:
        self.database_call = {"name": name, **kwargs}
        return self.database


def test_application_lifespan_owns_client_and_majority_database(
    settings: Settings,
    monkeypatch,
) -> None:
    stub = StubLifespanClient()
    monkeypatch.setattr(factory, "create_mongo_client", lambda _settings, **_options: stub)

    application = factory.create_app(settings)
    with TestClient(application):
        assert application.state.mongo_client is stub
        assert application.state.mongo_database is stub.database
        assert stub.database_call is not None
        assert stub.database_call["name"] == settings.mongodb.name
        assert stub.database_call["read_preference"] == ReadPreference.PRIMARY
        assert stub.database_call["read_concern"].level == "majority"
        assert stub.database_call["write_concern"].document == {"w": "majority"}

    stub.close.assert_awaited_once_with()
