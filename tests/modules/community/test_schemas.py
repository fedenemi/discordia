"""Unit tests for community Pydantic schemas."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import CreateServerRequest


class TestCreateServerRequestName:
    """Validate server name constraints."""

    def test_valid_name(self) -> None:
        request = CreateServerRequest(name="My Server", request_id=uuid4())
        assert request.name == "My Server"

    def test_name_is_stripped(self) -> None:
        request = CreateServerRequest(name="  My Server  ", request_id=uuid4())
        assert request.name == "My Server"

    def test_blank_name_after_strip_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="blank"):
            CreateServerRequest(name="   ", request_id=uuid4())

    def test_empty_name_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            CreateServerRequest(name="", request_id=uuid4())

    def test_name_at_max_length_is_accepted(self) -> None:
        name = "a" * 100
        request = CreateServerRequest(name=name, request_id=uuid4())
        assert request.name == name

    def test_name_over_max_length_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            CreateServerRequest(name="a" * 101, request_id=uuid4())

    def test_null_byte_in_name_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="null bytes"):
            CreateServerRequest(name="Server\x00Name", request_id=uuid4())

    def test_zero_width_space_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="printable characters"):
            CreateServerRequest(name="\u200b", request_id=uuid4())

    def test_internal_newline_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="line breaks"):
            CreateServerRequest(name="Server\nName", request_id=uuid4())

    def test_valid_unicode_emojis_accepted(self) -> None:
        request = CreateServerRequest(name="🚀 Gaming Lounge 🎮", request_id=uuid4())
        assert request.name == "🚀 Gaming Lounge 🎮"


class TestCreateServerRequestIconUrl:
    """Validate optional icon_url constraints."""

    def test_none_icon_url_is_accepted(self) -> None:
        request = CreateServerRequest(name="S", request_id=uuid4())
        assert request.icon_url is None

    def test_valid_https_url_is_accepted(self) -> None:
        url = "https://cdn.example.com/icon.png"
        request = CreateServerRequest(name="S", icon_url=url, request_id=uuid4())
        assert request.icon_url == url

    def test_valid_http_url_is_accepted(self) -> None:
        url = "http://cdn.example.com/icon.png"
        request = CreateServerRequest(name="S", icon_url=url, request_id=uuid4())
        assert request.icon_url == url

    def test_non_http_url_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="https://"):
            CreateServerRequest(
                name="S",
                icon_url="ftp://files.example.com/icon.png",
                request_id=uuid4(),
            )

    def test_blank_icon_url_becomes_none(self) -> None:
        request = CreateServerRequest(name="S", icon_url="  ", request_id=uuid4())
        assert request.icon_url is None

    def test_icon_url_is_stripped(self) -> None:
        url = "  https://cdn.example.com/icon.png  "
        request = CreateServerRequest(name="S", icon_url=url, request_id=uuid4())
        assert request.icon_url == url.strip()

    def test_null_byte_in_icon_url_is_rejected(self) -> None:
        with pytest.raises(ValidationError, match="null bytes"):
            CreateServerRequest(
                name="S",
                icon_url="https://cdn.example.com/icon\x00.png",
                request_id=uuid4(),
            )


class TestCreateServerRequestId:
    """Validate request_id for idempotency."""

    def test_valid_uuid_is_accepted(self) -> None:
        rid = uuid4()
        request = CreateServerRequest(name="S", request_id=rid)
        assert request.request_id == rid

    def test_missing_request_id_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            CreateServerRequest(name="S")

    def test_invalid_request_id_is_rejected(self) -> None:
        with pytest.raises(ValidationError):
            CreateServerRequest(name="S", request_id="not-a-uuid")
