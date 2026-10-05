"""Unit tests for category request validation and normalization."""

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import CreateCategoryRequest


class TestCreateCategoryRequest:
    """Keep category names printable, bounded, trimmed, and case-preserving."""

    def test_trims_outer_whitespace_and_preserves_visible_capitalization(self) -> None:
        request = CreateCategoryRequest(name="  Study Rooms  ")

        assert request.name == "Study Rooms"

    @pytest.mark.parametrize(
        ("name", "message"),
        [
            ("   ", "must not be blank"),
            ("Study\x00Rooms", "null bytes"),
            ("Study\nRooms", "printable characters"),
            ("Study\tRooms", "printable characters"),
            ("\nStudy\n", "printable characters"),
            ("\tStudy\t", "printable characters"),
            ("\rStudy\r", "printable characters"),
            ("Study\u200bRooms", "printable characters"),
        ],
    )
    def test_rejects_blank_null_and_control_characters(self, name: str, message: str) -> None:
        with pytest.raises(ValidationError) as error:
            CreateCategoryRequest(name=name)

        assert message in str(error.value)

    def test_accepts_exactly_one_hundred_characters_after_trim(self) -> None:
        request = CreateCategoryRequest(name=f"  {'A' * 100}  ")

        assert request.name == "A" * 100

    def test_rejects_a_name_longer_than_one_hundred_characters(self) -> None:
        with pytest.raises(ValidationError):
            CreateCategoryRequest(name="A" * 101)

    def test_rejects_extra_fields(self) -> None:
        with pytest.raises(ValidationError):
            CreateCategoryRequest.model_validate({"name": "Study", "position": 1})
