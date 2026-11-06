"""Verify the wire validation rules shared with forbidden-word consumers."""

import pytest
from pydantic import ValidationError

from app.modules.community.forbidden_words import ForbiddenWordsRequest


def test_normalizes_and_deduplicates_words():
    body = ForbiddenWordsRequest(
        words=[" SOL ", "sol", "SOLUCIÓN", "solucio\u0301n"], forbidden_words_version="1"
    )
    assert body.words == ["sol", "solución"]


@pytest.mark.parametrize("word", ["", "a b", "foo-bar", "a\n", "x" * 129, "!", "\u0301a"])
def test_rejects_invalid_words(word):
    with pytest.raises(ValidationError):
        ForbiddenWordsRequest(words=[word], forbidden_words_version="1")


def test_rejects_stale_revision_shape_and_extra_fields():
    with pytest.raises(ValidationError):
        ForbiddenWordsRequest.model_validate(
            {"words": [], "forbidden_words_version": "01", "extra": 1}
        )
