"""Unit tests for channel creation Pydantic schemas (DIS-121)."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import CreateChannelRequest


class TestCreateChannelRequest:
    """Verify input validation and normalization for channel creation."""

    def test_valid_text_channel_is_normalized_to_lowercase_and_stripped(self) -> None:
        request = CreateChannelRequest(name="  General-Chat  ", kind="text")
        assert request.name == "general-chat"
        assert request.kind == "text"
        assert request.topic == ""
        assert request.category_id is None

    def test_valid_voice_channel(self) -> None:
        category_id = uuid4()
        request = CreateChannelRequest(
            name="Lounge",
            kind="voice",
            topic="Hangout area",
            category_id=category_id,
        )
        assert request.name == "lounge"
        assert request.kind == "voice"
        assert request.topic == "Hangout area"
        assert request.category_id == category_id

    @pytest.mark.parametrize("invalid_kind", ["video", "audio", "announcement", "TEXT", "VOICE"])
    def test_invalid_kind_is_rejected(self, invalid_kind: str) -> None:
        with pytest.raises(ValidationError) as exc_info:
            CreateChannelRequest(name="random", kind=invalid_kind)
        assert "kind" in str(exc_info.value)

    def test_blank_name_is_rejected(self) -> None:
        with pytest.raises(ValidationError) as exc_info:
            CreateChannelRequest(name="   ", kind="text")
        assert "Channel name must not be blank" in str(exc_info.value)

    def test_empty_name_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            CreateChannelRequest(name="", kind="text")

    def test_null_byte_in_name_is_rejected(self) -> None:
        with pytest.raises(ValidationError) as exc_info:
            CreateChannelRequest(name="dev\x00chat", kind="text")
        assert "null bytes" in str(exc_info.value)

    def test_zero_width_space_in_name_is_rejected(self) -> None:
        with pytest.raises(ValidationError) as exc_info:
            CreateChannelRequest(name="general\u200b", kind="text")
        assert "printable characters" in str(exc_info.value)

    def test_newline_in_name_is_rejected(self) -> None:
        with pytest.raises(ValidationError) as exc_info:
            CreateChannelRequest(name="general\nchat", kind="text")
        assert "no line breaks" in str(exc_info.value)

    def test_name_exceeding_100_chars_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            CreateChannelRequest(name="a" * 101, kind="text")

    def test_name_at_100_chars_is_accepted(self) -> None:
        request = CreateChannelRequest(name="a" * 100, kind="text")
        assert len(request.name) == 100

    def test_null_byte_in_topic_is_rejected(self) -> None:
        with pytest.raises(ValidationError) as exc_info:
            CreateChannelRequest(name="rules", kind="text", topic="Rule 1\x00No spam")
        assert "null bytes" in str(exc_info.value)

    def test_topic_exceeding_1024_chars_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            CreateChannelRequest(name="rules", kind="text", topic="t" * 1025)

    def test_topic_at_1024_chars_is_accepted(self) -> None:
        request = CreateChannelRequest(name="rules", kind="text", topic="t" * 1024)
        assert len(request.topic) == 1024
