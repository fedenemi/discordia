"""Unit tests for message schemas, boundaries, and domain exceptions."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.messages import (
    ChannelHistoryResponse,
    ChannelStreamFencedError,
    MessageError,
    MessageResult,
    MessageValidationError,
    SendMessageCommand,
    SequenceAllocationError,
)


def test_send_message_command_accepts_valid_payload() -> None:
    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    client_message_id = uuid4()

    command = SendMessageCommand(
        server_id=server_id,
        channel_id=channel_id,
        author_id=author_id,
        client_message_id=client_message_id,
        content="Hello world!",
    )

    assert command.server_id == server_id
    assert command.channel_id == channel_id
    assert command.author_id == author_id
    assert command.client_message_id == client_message_id
    assert command.content == "Hello world!"


def test_send_message_command_accepts_exact_boundary_content() -> None:
    command = SendMessageCommand(
        server_id=uuid4(),
        channel_id=uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        content="x" * 2000,
    )

    assert len(command.content) == 2000


def test_send_message_command_accepts_multiline_content() -> None:
    command = SendMessageCommand(
        server_id=uuid4(),
        channel_id=uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        content="Line 1\nLine 2\n\tLine 3",
    )

    assert "Line 1" in command.content


@pytest.mark.parametrize(
    "invalid_content",
    [
        "",  # Empty string
        " ",  # Single space
        "   \t \n  \r  ",  # Tabs, newlines, spaces
        "\u00a0\u2003\u3000",  # Unicode whitespace characters
    ],
)
def test_send_message_command_rejects_empty_or_whitespace_content(
    invalid_content: str,
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        SendMessageCommand(
            server_id=uuid4(),
            channel_id=uuid4(),
            author_id=uuid4(),
            client_message_id=uuid4(),
            content=invalid_content,
        )

    errors = exc_info.value.errors()
    assert any("content" in error["loc"] for error in errors)


@pytest.mark.parametrize(
    "content_with_null_byte",
    [
        "\x00",
        "hola \x00 mundo!",
        "prefix\x00",
        "\x00suffix",
    ],
)
def test_send_message_command_rejects_null_bytes(content_with_null_byte: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        SendMessageCommand(
            server_id=uuid4(),
            channel_id=uuid4(),
            author_id=uuid4(),
            client_message_id=uuid4(),
            content=content_with_null_byte,
        )

    errors = exc_info.value.errors()
    assert any("null bytes" in error["msg"] for error in errors)


def test_send_message_command_rejects_oversized_content() -> None:
    with pytest.raises(ValidationError) as exc_info:
        SendMessageCommand(
            server_id=uuid4(),
            channel_id=uuid4(),
            author_id=uuid4(),
            client_message_id=uuid4(),
            content="x" * 2001,
        )

    errors = exc_info.value.errors()
    assert any("content" in error["loc"] for error in errors)


@pytest.mark.parametrize(
    "field",
    ["server_id", "channel_id", "author_id", "client_message_id"],
)
def test_send_message_command_rejects_invalid_uuid(field: str) -> None:
    payload = {
        "server_id": uuid4(),
        "channel_id": uuid4(),
        "author_id": uuid4(),
        "client_message_id": uuid4(),
        "content": "Valid message",
    }
    payload[field] = "not-a-valid-uuid"

    with pytest.raises(ValidationError) as exc_info:
        SendMessageCommand.model_validate(payload)

    errors = exc_info.value.errors()
    assert any(field in error["loc"] for error in errors)


@pytest.mark.parametrize(
    "none_field",
    ["server_id", "channel_id", "author_id", "client_message_id", "content"],
)
def test_send_message_command_rejects_none_in_any_field(none_field: str) -> None:
    payload = {
        "server_id": uuid4(),
        "channel_id": uuid4(),
        "author_id": uuid4(),
        "client_message_id": uuid4(),
        "content": "Valid message",
    }
    payload[none_field] = None

    with pytest.raises(ValidationError) as exc_info:
        SendMessageCommand.model_validate(payload)

    errors = exc_info.value.errors()
    assert any(none_field in error["loc"] for error in errors)


def test_send_message_command_rejects_extra_fields() -> None:
    with pytest.raises(ValidationError) as exc_info:
        SendMessageCommand.model_validate(
            {
                "server_id": uuid4(),
                "channel_id": uuid4(),
                "author_id": uuid4(),
                "client_message_id": uuid4(),
                "content": "Valid message",
                "unexpected_field": "injected",
            }
        )

    errors = exc_info.value.errors()
    assert any("unexpected_field" in error["loc"] for error in errors)


def test_message_result_maps_from_document_with_underscore_id() -> None:
    doc_id = uuid4()
    server_id = uuid4()
    channel_id = uuid4()
    author_id = uuid4()
    client_message_id = uuid4()
    now = datetime(2026, 9, 9, 12, 0, tzinfo=UTC)

    result = MessageResult.model_validate(
        {
            "_id": doc_id,
            "server_id": server_id,
            "channel_id": channel_id,
            "author_id": author_id,
            "client_message_id": client_message_id,
            "sequence": 42,
            "content": "Hello from document",
            "created_at": now,
        }
    )

    assert result.id == doc_id
    assert result.server_id == server_id
    assert result.sequence == 42
    assert result.content == "Hello from document"
    assert result.created_at == now


def test_message_result_maps_from_id_attribute() -> None:
    doc_id = uuid4()
    result = MessageResult(
        id=doc_id,
        server_id=uuid4(),
        channel_id=uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        sequence=1,
        content="Hello from kwargs",
        created_at=datetime.now(UTC),
    )

    assert result.id == doc_id
    assert result.sequence == 1


def test_domain_exceptions_hierarchy() -> None:
    assert issubclass(MessageValidationError, MessageError)
    assert issubclass(ChannelStreamFencedError, MessageError)
    assert issubclass(SequenceAllocationError, MessageError)


def test_channel_history_response_empty() -> None:
    response = ChannelHistoryResponse(items=[], has_more=False, next_cursor=None)
    assert response.items == []
    assert response.has_more is False
    assert response.next_cursor is None


def test_channel_history_response_with_items_and_next_cursor() -> None:
    msg = MessageResult(
        id=uuid4(),
        server_id=uuid4(),
        channel_id=uuid4(),
        author_id=uuid4(),
        client_message_id=uuid4(),
        sequence=15,
        content="History message",
        created_at=datetime.now(UTC),
    )
    response = ChannelHistoryResponse(items=[msg], has_more=True, next_cursor=15)
    assert len(response.items) == 1
    assert response.items[0].sequence == 15
    assert response.has_more is True
    assert response.next_cursor == 15


def test_channel_history_response_is_frozen() -> None:
    response = ChannelHistoryResponse(items=[], has_more=False, next_cursor=None)
    with pytest.raises(ValidationError):
        response.has_more = True  # type: ignore[misc]
