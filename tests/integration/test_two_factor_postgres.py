import base64
import hashlib
import hmac
import struct
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from pwdlib import PasswordHash
from sqlalchemy import delete, func, insert, select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import TwoFactorSettings
from app.core.factory import create_app
from app.modules.identity.models import Session as LoginSession
from app.modules.identity.models import (
    TwoFactorChallenge,
    TwoFactorConfiguration,
    TwoFactorRecoveryCode,
    User,
)
from tests.conftest import IntegrationDatabase


def _totp(secret: str, at: datetime) -> str:
    padding = "=" * (-len(secret) % 8)
    key = base64.b32decode(secret + padding)
    counter = int(at.timestamp()) // 30
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    binary = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{binary % 1_000_000:06d}"


async def _clean_user(engine: AsyncEngine, user_id: UUID) -> None:
    async with engine.begin() as connection:
        await connection.execute(
            delete(TwoFactorChallenge).where(TwoFactorChallenge.user_id == user_id)
        )
        await connection.execute(
            delete(TwoFactorRecoveryCode).where(TwoFactorRecoveryCode.user_id == user_id)
        )
        await connection.execute(
            delete(TwoFactorConfiguration).where(TwoFactorConfiguration.user_id == user_id)
        )
        await connection.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
        await connection.execute(delete(User).where(User.id == user_id))


@pytest.mark.integration
async def test_real_totp_challenge_recovery_concurrency_and_disable(
    integration_database: IntegrationDatabase,
    runtime_engine: AsyncEngine,
) -> None:
    user_id = uuid4()
    email = f"{user_id}@example.test"
    password = "CorrectPassword1"
    async with runtime_engine.begin() as connection:
        await connection.execute(
            insert(User).values(
                id=user_id,
                email=email,
                password_hash=PasswordHash.recommended().hash(password),
            )
        )

    settings = integration_database.runtime.model_copy(
        update={
            "two_factor": TwoFactorSettings(
                enabled=True,
                encryption_key_id="integration-two-factor-key-v1",
                encryption_key="AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
            )
        }
    )
    application = create_app(settings)

    try:
        with TestClient(application) as client:
            enrollment = client.post(
                "/api/v1/users/me/two-factor/totp",
                headers={"X-Discordia-User-Id": str(user_id)},
            )
            assert enrollment.status_code == 201
            provisioning_uri = enrollment.json()["provisioning_uri"]
            secret = parse_qs(urlparse(provisioning_uri).query)["secret"][0]

            confirmation = client.post(
                "/api/v1/users/me/two-factor/totp/confirmation",
                headers={"X-Discordia-User-Id": str(user_id)},
                json={"code": _totp(secret, datetime.now(UTC))},
            )
            assert confirmation.status_code == 200
            recovery_code = confirmation.json()["recovery_codes"][0]

            async with runtime_engine.connect() as connection:
                protected_configuration = (
                    await connection.execute(
                        select(
                            TwoFactorConfiguration.totp_secret_ciphertext,
                            TwoFactorConfiguration.encryption_key_id,
                        ).where(TwoFactorConfiguration.user_id == user_id)
                    )
                ).one()
                persisted_recovery_hashes = list(
                    (
                        await connection.execute(
                            select(TwoFactorRecoveryCode.code_hash).where(
                                TwoFactorRecoveryCode.user_id == user_id
                            )
                        )
                    ).scalars()
                )
            assert secret.encode() not in protected_configuration.totp_secret_ciphertext
            assert protected_configuration.encryption_key_id == "integration-two-factor-key-v1"
            assert recovery_code.encode() not in persisted_recovery_hashes

            first_factor = client.post(
                "/api/v1/users/sessions",
                json={
                    "email": email,
                    "password": password,
                    "refresh_token_delivery": "body",
                },
            )
            assert first_factor.status_code == 202
            assert "access_token" not in first_factor.json()
            assert "refresh_token" not in first_factor.json()

            invalid = client.post(
                "/api/v1/users/sessions/two-factor",
                json={
                    "challenge": first_factor.json()["challenge"],
                    "totp_code": "000000",
                },
            )
            assert invalid.status_code == 401

            authenticated = client.post(
                "/api/v1/users/sessions/two-factor",
                json={
                    "challenge": first_factor.json()["challenge"],
                    "totp_code": _totp(secret, datetime.now(UTC) + timedelta(seconds=30)),
                },
            )
            assert authenticated.status_code == 201

            replay = client.post(
                "/api/v1/users/sessions/two-factor",
                json={
                    "challenge": first_factor.json()["challenge"],
                    "totp_code": _totp(secret, datetime.now(UTC) + timedelta(seconds=30)),
                },
            )
            assert replay.status_code == 401

            recovery_challenges = [
                client.post(
                    "/api/v1/users/sessions",
                    json={
                        "email": email,
                        "password": password,
                        "refresh_token_delivery": "body",
                    },
                ).json()["challenge"]
                for _ in range(2)
            ]

            def redeem_recovery_code(challenge: str):
                return client.post(
                    "/api/v1/users/sessions/two-factor",
                    json={
                        "challenge": challenge,
                        "recovery_code": recovery_code,
                    },
                )

            with ThreadPoolExecutor(max_workers=2) as executor:
                concurrent_responses = list(executor.map(redeem_recovery_code, recovery_challenges))
            assert sorted(response.status_code for response in concurrent_responses) == [201, 401]

            wrong_disable = client.request(
                "DELETE",
                "/api/v1/users/me/two-factor",
                headers={"X-Discordia-User-Id": str(user_id)},
                json={"password": "WrongPassword1"},
            )
            assert wrong_disable.status_code == 401
            disabled = client.request(
                "DELETE",
                "/api/v1/users/me/two-factor",
                headers={"X-Discordia-User-Id": str(user_id)},
                json={"password": password},
            )
            assert disabled.status_code == 204

            future_login = client.post(
                "/api/v1/users/sessions",
                json={
                    "email": email,
                    "password": password,
                    "refresh_token_delivery": "body",
                },
            )
            assert future_login.status_code == 201

        async with runtime_engine.connect() as connection:
            stored_configuration = await connection.scalar(
                select(TwoFactorConfiguration.user_id).where(
                    TwoFactorConfiguration.user_id == user_id
                )
            )
            recovery_count = await connection.scalar(
                select(func.count())
                .select_from(TwoFactorRecoveryCode)
                .where(TwoFactorRecoveryCode.user_id == user_id)
            )
            session_count = await connection.scalar(
                select(func.count())
                .select_from(LoginSession)
                .where(LoginSession.user_id == user_id)
            )

        assert stored_configuration is None
        assert recovery_count == 0
        assert session_count == 3
    finally:
        await _clean_user(runtime_engine, user_id)
