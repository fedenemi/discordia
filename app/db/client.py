"""Construct the reusable asynchronous MongoDB client for this process."""

from pymongo import AsyncMongoClient
from pymongo.server_api import ServerApi

from app.core.config import MongoSettings


def create_mongo_client(settings: MongoSettings) -> AsyncMongoClient:
    """Create a lazy async client without opening a network connection.

    The caller owns the client and must close it when the application or
    migration process ends.
    """
    return AsyncMongoClient(
        settings.uri,
        appname="discordia-communications",
        server_api=ServerApi("1"),
    )
