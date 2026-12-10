"""Verify the service-only recipient existence query without leaking account fields."""

from unittest.mock import AsyncMock
from uuid import uuid4

import httpx

from app.core.config import InternalServiceSettings
from app.core.factory import create_app
from app.db.session import get_session
from app.modules.identity.accounts.directory import account_exists


async def test_account_exists_selects_only_primary_key_existence():
    session = AsyncMock()
    user = uuid4()
    for exists in (False, True):
        session.scalar.return_value = exists
        assert await account_exists(session, user) is exists
        statement = session.scalar.call_args.args[0]
        assert "EXISTS" in str(statement)
        assert "password_hash" not in str(statement)
        assert list(statement.compile().params.values()) == [user]


async def test_directory_authentication_precedes_validation_and_database(settings):
    settings.internal_service = InternalServiceSettings(credential="directory-test-only")
    app = create_app(settings)
    session = AsyncMock()

    async def scoped_session():
        yield session

    app.dependency_overrides[get_session] = scoped_session
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        path = "/internal/v1/account-existence"
        for headers in ({}, {"X-Service-Authorization": "wrong"}):
            response = await client.post(path, content="invalid", headers=headers)
            assert response.status_code == 401
        session.scalar.assert_not_called()
        headers = {"X-Service-Authorization": "directory-test-only"}
        for exists in (True, False):
            session.scalar.return_value = exists
            response = await client.post(path, json={"user_id": str(uuid4())}, headers=headers)
            assert response.status_code == 200
            assert response.json() == {"exists": exists}
            assert response.headers["cache-control"] == "no-store"
        response = await client.post(
            path, json={"user_id": str(uuid4()), "email": "hidden"}, headers=headers
        )
        assert response.status_code == 422


async def test_unconfigured_directory_fails_closed(settings):
    settings.internal_service = InternalServiceSettings(credential="")
    app = create_app(settings)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post(
            "/internal/v1/account-existence", json={"user_id": str(uuid4())}
        )
        assert response.status_code == 401
