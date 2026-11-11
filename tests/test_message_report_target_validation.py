"""Transport and repository tests for moderation-report message targets."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import httpx
import pytest
from pymongo import ReadPreference
from pymongo.read_concern import ReadConcern

from app.core.config import InternalServiceIngressSettings, MongoSettings, Settings
from app.core.factory import create_app
from app.modules.messages.deps import get_message_service
from app.modules.messages.repository import MessageRepository
from app.modules.messages.schemas import MessageReportTargetDecisionResponse

SERVER_ID = "9e1d7e51-40cf-4f36-8927-c2c1b5f27530"
CHANNEL_ID = "116eaf40-121a-42e7-91a4-e1edf32f54ba"
MESSAGE_ID = "f60be727-b3ce-421b-b8bd-a69b8f244600"
AUTHOR_ID = "b95327ab-cccb-4895-bef5-5c37bb2e04e8"
CREATED_AT = datetime(2026, 11, 7, 12, tzinfo=UTC)
AUTH_HEADER = "X-Service-Authorization"
AUTH_CREDENTIAL = "internal-test-credential"
ENDPOINT = "/internal/v1/message-report-target-decisions"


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


def _message_service_override(app, service) -> None:
    async def provide_service():
        return service

    app.dependency_overrides[get_message_service] = provide_service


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


@pytest.mark.asyncio
async def test_authentication_precedes_body_validation_and_service_access() -> None:
    service = AsyncMock()
    app = create_app(_settings())
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        missing = await client.post(ENDPOINT, content=b"not-json")
        invalid = await client.post(
            ENDPOINT,
            json={"server_id": "reflected-value"},
            headers={AUTH_HEADER: "wrong"},
        )

    assert missing.status_code == invalid.status_code == 401
    assert missing.json() == invalid.json() == {"detail": "Service authentication required"}
    assert missing.headers["cache-control"] == invalid.headers["cache-control"] == "no-store"
    service.read_message_report_target.assert_not_awaited()


@pytest.mark.asyncio
async def test_empty_internal_credential_fails_closed() -> None:
    service = AsyncMock()
    app = create_app(_settings(credential=""))
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        response = await client.post(
            ENDPOINT,
            json={"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "message_id": MESSAGE_ID},
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )

    assert response.status_code == 401
    service.read_message_report_target.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        {"server_id": SERVER_ID.upper(), "channel_id": CHANNEL_ID, "message_id": MESSAGE_ID},
        {
            "server_id": SERVER_ID,
            "channel_id": CHANNEL_ID.replace("-", ""),
            "message_id": MESSAGE_ID,
        },
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "message_id": "invalid"},
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "message_id": MESSAGE_ID, "extra": "x"},
        {"server_id": SERVER_ID, "channel_id": CHANNEL_ID},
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
    assert response.headers["cache-control"] == "no-store"
    service.read_message_report_target.assert_not_awaited()


@pytest.mark.asyncio
async def test_exact_success_contains_only_stable_metadata() -> None:
    service = AsyncMock()
    service.read_message_report_target.return_value = MessageReportTargetDecisionResponse(
        server_id=SERVER_ID,
        channel_id=CHANNEL_ID,
        message_id=MESSAGE_ID,
        author_user_id=AUTHOR_ID,
        message_created_at=CREATED_AT,
    )
    app = create_app(_settings())
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        response = await client.post(
            ENDPOINT,
            json={"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "message_id": MESSAGE_ID},
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )

    assert response.status_code == 200
    assert response.json() == {
        "server_id": SERVER_ID,
        "channel_id": CHANNEL_ID,
        "message_id": MESSAGE_ID,
        "author_user_id": AUTHOR_ID,
        "message_created_at": "2026-11-07T12:00:00Z",
    }
    assert response.headers["cache-control"] == "no-store"
    assert not set(response.json()).intersection(
        {"content", "attachments", "edit_history", "reactions", "profile", "access_token"}
    )
    service.read_message_report_target.assert_awaited_once_with(
        UUID(SERVER_ID), UUID(CHANNEL_ID), UUID(MESSAGE_ID)
    )


@pytest.mark.asyncio
async def test_unavailable_target_returns_neutral_404() -> None:
    service = AsyncMock()
    service.read_message_report_target.return_value = None
    app = create_app(_settings())
    _message_service_override(app, service)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://communications.test"
    ) as client:
        response = await client.post(
            ENDPOINT,
            json={"server_id": SERVER_ID, "channel_id": CHANNEL_ID, "message_id": MESSAGE_ID},
            headers={AUTH_HEADER: AUTH_CREDENTIAL},
        )

    assert response.status_code == 404
    assert response.json() == {"detail": "message_report_target_not_found"}
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "server_deleted,stream_present,message_present,expected",
    [
        (True, True, True, False),
        (False, False, True, False),
        (False, True, False, False),
        (False, True, True, True),
    ],
)
async def test_repository_reads_only_exact_metadata_in_one_primary_snapshot(
    server_deleted: bool,
    stream_present: bool,
    message_present: bool,
    expected: bool,
) -> None:
    client, session = _mock_session_context()
    database = MagicMock()
    database.server_streams.find_one = AsyncMock(
        return_value={"deleted_at": CREATED_AT} if server_deleted else None
    )
    database.channel_streams.find_one = AsyncMock(
        return_value={"_id": UUID(CHANNEL_ID)} if stream_present else None
    )
    database.messages.find_one = AsyncMock(
        return_value={
            "_id": UUID(MESSAGE_ID),
            "author_id": UUID(AUTHOR_ID),
            "created_at": CREATED_AT,
            "content": "must never be projected",
        }
        if message_present
        else None
    )
    repository = MessageRepository(database=database, client=client)

    result = await repository.read_message_report_target(
        UUID(SERVER_ID), UUID(CHANNEL_ID), UUID(MESSAGE_ID)
    )

    assert (result is not None) is expected
    if result is not None:
        assert result.model_dump() == {
            "server_id": UUID(SERVER_ID),
            "channel_id": UUID(CHANNEL_ID),
            "message_id": UUID(MESSAGE_ID),
            "author_user_id": UUID(AUTHOR_ID),
            "message_created_at": CREATED_AT,
        }
    transaction = session.start_transaction.call_args.kwargs
    assert transaction["read_concern"] == ReadConcern("snapshot")
    assert transaction["write_concern"].document == {"w": "majority"}
    assert transaction["read_preference"] == ReadPreference.PRIMARY
    assert transaction["max_commit_time_ms"] == 3000
    if server_deleted:
        database.channel_streams.find_one.assert_not_awaited()
        database.messages.find_one.assert_not_awaited()
    elif not stream_present:
        database.messages.find_one.assert_not_awaited()
    else:
        database.messages.find_one.assert_awaited_once_with(
            {
                "_id": UUID(MESSAGE_ID),
                "server_id": UUID(SERVER_ID),
                "channel_id": UUID(CHANNEL_ID),
                "deleted_at": None,
            },
            projection={"_id": 1, "author_id": 1, "created_at": 1},
            session=session,
        )
    database.messages.insert_one.assert_not_called()
    database.messages.update_one.assert_not_called()
    database.messages.delete_one.assert_not_called()
