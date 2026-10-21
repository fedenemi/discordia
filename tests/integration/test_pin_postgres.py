import base64
import hashlib
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from pwdlib import PasswordHash
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.factory import create_app
from app.modules.identity.models import DevicePinCredential, User
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.pin.security import (
    LengthPrefixedPinSecretBinder,
    RandomDeviceCredentialIssuer,
)
from tests.conftest import IntegrationDatabase


async def _seed_user(engine: AsyncEngine) -> UUID:
    user_id = uuid4()
    async with engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=f"{user_id}@example.test",
                password_hash="encoded-password-hash",
            )
        )
    return user_id


async def _clean_user(engine: AsyncEngine, user_id: UUID) -> None:
    async with engine.begin() as connection:
        await connection.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
        await connection.execute(
            delete(DevicePinCredential).where(DevicePinCredential.user_id == user_id)
        )
        await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_real_pin_enrollment_lockout_and_session_creation(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    user_id = await _seed_user(runtime_engine)
    application = create_app(integration_database.runtime)
    pin = "123456"

    try:
        with TestClient(application) as client:
            enrollment = client.post(
                "/api/v1/users/me/pin-credentials",
                headers={"X-Discordia-User-Id": str(user_id)},
                json={"pin": pin},
            )
            assert enrollment.status_code == 201
            device_credential = enrollment.json()["device_credential"]

            other_device = RandomDeviceCredentialIssuer().issue().client_value
            unknown_device = client.post(
                "/api/v1/users/sessions/pin",
                json={"device_credential": other_device, "pin": pin},
            )
            assert unknown_device.status_code == 401

            for _ in range(4):
                rejected = client.post(
                    "/api/v1/users/sessions/pin",
                    json={"device_credential": device_credential, "pin": "000000"},
                )
                assert rejected.status_code == 401
            locked = client.post(
                "/api/v1/users/sessions/pin",
                json={"device_credential": device_credential, "pin": "000000"},
            )
            still_locked = client.post(
                "/api/v1/users/sessions/pin",
                json={"device_credential": device_credential, "pin": pin},
            )

        assert locked.status_code == 423
        assert still_locked.status_code == 423

        credential_bytes = base64.urlsafe_b64decode(device_credential + "=")
        lookup_key = hashlib.sha256(credential_bytes).digest()
        async with runtime_engine.connect() as connection:
            stored = (
                await connection.execute(
                    select(
                        DevicePinCredential.credential_hash,
                        DevicePinCredential.pin_hash,
                        DevicePinCredential.failed_attempts,
                        DevicePinCredential.locked_until,
                    ).where(DevicePinCredential.user_id == user_id)
                )
            ).one()
        assert stored.credential_hash == lookup_key
        assert stored.failed_attempts == 5
        assert stored.locked_until > datetime.now(UTC)
        assert device_credential not in stored.pin_hash
        assert pin not in stored.pin_hash
        bound_secret = LengthPrefixedPinSecretBinder().bind(device_credential, pin)
        assert PasswordHash.recommended().verify(bound_secret, stored.pin_hash)

        async with runtime_engine.begin() as connection:
            await connection.execute(
                update(DevicePinCredential)
                .where(DevicePinCredential.user_id == user_id)
                .values(locked_until=datetime.now(UTC) - timedelta(seconds=1))
            )

        with TestClient(application) as client:
            authenticated = client.post(
                "/api/v1/users/sessions/pin",
                json={"device_credential": device_credential, "pin": pin},
            )

        assert authenticated.status_code == 201
        assert authenticated.json()["identity"]["user_id"] == str(user_id)
        assert authenticated.json()["refresh_token"]
        session_id = UUID(authenticated.json()["identity"]["session_id"])
        async with runtime_engine.connect() as connection:
            persisted = (
                await connection.execute(
                    select(
                        DevicePinCredential.failed_attempts,
                        DevicePinCredential.locked_until,
                        func.count(LoginSession.id),
                    )
                    .join(
                        LoginSession,
                        LoginSession.user_id == DevicePinCredential.user_id,
                    )
                    .where(
                        DevicePinCredential.user_id == user_id,
                        LoginSession.id == session_id,
                    )
                    .group_by(
                        DevicePinCredential.failed_attempts,
                        DevicePinCredential.locked_until,
                    )
                )
            ).one()
        assert persisted == (0, None, 1)
    finally:
        await _clean_user(runtime_engine, user_id)
