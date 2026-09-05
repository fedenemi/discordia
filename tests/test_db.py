from pymongo import AsyncMongoClient

from app.core.config import Settings
from app.db.client import create_mongo_client


async def test_client_creation_is_lazy(settings: Settings) -> None:
    client = create_mongo_client(settings.mongodb)

    try:
        assert isinstance(client, AsyncMongoClient)
        assert client[settings.mongodb.name].name == settings.mongodb.name
    finally:
        await client.close()
