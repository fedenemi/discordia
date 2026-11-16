"""Transport and repository tests for exact committed channel sequences."""

from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import httpx
import pytest
from bson.int64 import Int64
from pymongo import ReadPreference
from pymongo.read_concern import ReadConcern

from app.core.config import InternalServiceIngressSettings, MongoSettings, Settings
from app.core.factory import create_app
from app.modules.messages.deps import get_message_service
from app.modules.messages.repository import MessageRepository

SERVER_ID = "9e1d7e51-40cf-4f36-8927-c2c1b5f27530"
CHANNEL_ID = "116eaf40-121a-42e7-91a4-e1edf32f54ba"
AUTH_HEADER = "X-Service-Authorization"
AUTH_CREDENTIAL = "internal-test-credential"
ENDPOINT = "/internal/v1/channel-sequence-validations"


def _settings(credential: str = AUTH_CREDENTIAL) -> Settings:
    return Settings(
        _env_file=None,
        mongodb=MongoSettings(
            host="localhost",
            port=27017,
            name="discordia_communications_test",
            user="communications_test",
            password="test-only-password",
        ),
        internal_service=InternalServiceIngressSettings(
            auth_header=AUTH_HEADER,
            credential=credential,
        ),
    )


def _mock_session_context() -> tuple[MagicMock, AsyncMock]:
    session = AsyncMock()
    transaction_context = AsyncMock()
    transaction_context.__aenter__.return_value = session
    transaction_context.__aexit__.return_value = None
    session.start_transaction = AsyncMock(return_value=transaction_context)

    session_context = AsyncMock()
    session_context.__aenter__.return_value = session
    session_context.__aexit__.return_value = None
    client = MagicMock()
    client.start_session.return_value = session_context
    return client, session


def _message_service_override(app, service):
    async def provide_service():
        return service

    app.dependency_overrides[get_message_service] = provide_service


@pytest.mark.asyncio
async def test_authentication_rejects_before_message_service_access() -> None:
    service = AsyncMock()
    app = create_app(_settings())
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        response = await client.post(ENDPOINT, content=b"not-json")
        wrong_credential = await client.post(
            ENDPOINT,
            json={"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "1"},
            headers={AUTH_HEADER: "wrong"},
        )

    assert response.status_code == wrong_credential.status_code == 401
    assert response.json() == {"detail": "Service authentication required"}
    service.has_committed_channel_sequence.assert_not_awaited()


@pytest.mark.asyncio
async def test_empty_credential_fails_closed() -> None:
    service = AsyncMock()
    app = create_app(_settings(credential=""))
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        response = await client.post(
            ENDPOINT,
            json={"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "1"},
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )

    assert response.status_code == 401
    service.has_committed_channel_sequence.assert_not_awaited()


@pytest.mark.asyncio
async def test_lifespan_uses_internal_credential_loaded_from_dotenv(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path,
) -> None:
    credential = "dotenv-only-internal-credential"
    monkeypatch.chdir(tmp_path)
    monkeypatch.delenv("INTERNAL_SERVICE_CREDENTIAL", raising=False)
    monkeypatch.delenv("INTERNAL_SERVICE_AUTH_HEADER", raising=False)
    (tmp_path / ".env").write_text(
        "\n".join(
            [
                "MONGODB_HOST=localhost",
                "MONGODB_PORT=27017",
                "MONGODB_NAME=communications_dotenv_test",
                "MONGODB_USER=communications_test",
                "MONGODB_PASSWORD=test-only-password",
                f"INTERNAL_SERVICE_CREDENTIAL={credential}",
            ]
        ),
        encoding="utf-8",
    )

    mongo_client = MagicMock()
    mongo_client.get_database.return_value = MagicMock()
    mongo_client.close = AsyncMock()
    monkeypatch.setattr(
        "app.core.factory.create_mongo_client", lambda _settings, **_options: mongo_client
    )
    outbox_processor = MagicMock()
    outbox_processor.stop = AsyncMock()
    monkeypatch.setattr(
        "app.core.factory.OutboxProcessor",
        lambda *args, **kwargs: outbox_processor,
    )

    service = AsyncMock()
    service.has_committed_channel_sequence.return_value = True
    dependency_calls = 0

    async def provide_service():
        nonlocal dependency_calls
        dependency_calls += 1
        return service

    app = create_app()
    app.dependency_overrides[get_message_service] = provide_service
    payload = {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "1"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        before_startup = await client.post(
            ENDPOINT,
            json=payload,
            headers={AUTH_HEADER: credential},
        )
    assert before_startup.status_code == 401
    assert dependency_calls == 0

    async with app.router.lifespan_context(app):
        assert app.state.settings.internal_service.credential.get_secret_value() == credential
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
        ) as client:
            valid = await client.post(
                ENDPOINT,
                json=payload,
                headers={AUTH_HEADER: credential},
            )
            invalid = await client.post(
                ENDPOINT,
                json=payload,
                headers={AUTH_HEADER: "wrong-credential"},
            )

    assert valid.status_code == 200
    assert invalid.status_code == 401
    assert dependency_calls == 1
    service.has_committed_channel_sequence.assert_awaited_once_with(
        UUID(SERVER_ID), UUID(CHANNEL_ID), 1
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        {"server_id": SERVER_ID.upper(), "channel_id": CHANNEL_ID, "sequence": "1"},
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID.replace("-", ""), "sequence": "1"},
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "0"},
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "01"},
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "+1"},
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "-1"},
        {
            "server_id": SERVER_ID,
            "channel_id": CHANNEL_ID,
            "sequence": "9223372036854775808",
        },
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": 1},
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "1", "extra": "x"},
    ],
)
async def test_malformed_input_returns_generic_422(payload: dict[str, object]) -> None:
    service = AsyncMock()
    app = create_app(_settings())
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        response = await client.post(
            ENDPOINT,
            json=payload,
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )

    assert response.status_code == 422
    assert response.json() == {"detail": "Invalid request"}
    service.has_committed_channel_sequence.assert_not_awaited()


@pytest.mark.asyncio
async def test_exact_success_echoes_identifiers_and_sequence_without_content() -> None:
    service = AsyncMock()
    service.has_committed_channel_sequence.return_value = True
    app = create_app(_settings())
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        response = await client.post(
            ENDPOINT,
            json={
                "server_id": SERVER_ID,
                "channel_id": CHANNEL_ID,
                "sequence": "9223372036854775807",
            },
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )

    assert response.status_code == 200
    assert response.json() == {
        "committed": True,
        "server_id": SERVER_ID,
        "channel_id": CHANNEL_ID,
        "sequence": "9223372036854775807",
    }
    assert "content" not in response.json()
    service.has_committed_channel_sequence.assert_awaited_once_with(
        UUID(SERVER_ID), UUID(CHANNEL_ID), 9_223_372_036_854_775_807
    )


@pytest.mark.asyncio
async def test_negative_decision_is_409_with_only_committed_false() -> None:
    service = AsyncMock()
    service.has_committed_channel_sequence.return_value = False
    app = create_app(_settings())
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        response = await client.post(
            ENDPOINT,
            json={"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "sequence": "43"},
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )

    assert response.status_code == 409
    assert response.json() == {"committed": False}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("stream", "message", "expected"),
    [
        (None, {"_id": "message"}, False),
        ({"_id": CHANNEL_ID, "last_sequence": Int64(9)}, None, False),
        ({"_id": CHANNEL_ID, "last_sequence": Int64(1)}, {"_id": "message"}, True),
    ],
)
async def test_repository_checks_exact_message_in_primary_snapshot_transaction(
    stream: dict[str, object] | None,
    message: dict[str, object] | None,
    expected: bool,
) -> None:
    client, session = _mock_session_context()
    database = MagicMock()
    database.server_streams.find_one = AsyncMock(return_value=None)
    database.channel_streams.find_one = AsyncMock(return_value=stream)
    database.messages.find_one = AsyncMock(return_value=message)
    repository = MessageRepository(database=database, client=client)

    result = await repository.has_committed_channel_sequence(UUID(SERVER_ID), UUID(CHANNEL_ID), 1)

    assert result is expected
    session.start_transaction.assert_awaited_once()
    transaction = session.start_transaction.call_args.kwargs
    assert transaction["read_concern"] == ReadConcern("snapshot")
    assert transaction["write_concern"].document == {"w": "majority"}
    assert transaction["read_preference"] == ReadPreference.PRIMARY
    assert transaction["max_commit_time_ms"] == 3000
    database.channel_streams.find_one.assert_awaited_once_with(
        {"_id": UUID(CHANNEL_ID), "server_id": UUID(SERVER_ID), "deleted_at": None},
        projection={"_id": 1},
        session=session,
    )
    if stream is None:
        database.messages.find_one.assert_not_awaited()
    else:
        database.messages.find_one.assert_awaited_once_with(
            {
                "server_id": UUID(SERVER_ID),
                "channel_id": UUID(CHANNEL_ID),
                "sequence": Int64(1),
            },
            projection={"_id": 1},
            session=session,
        )
