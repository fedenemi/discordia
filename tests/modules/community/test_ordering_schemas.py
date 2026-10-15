"""Validation tests for the bounded navigation reorder contract."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import ReorderNavigationRequest


def test_category_move_omits_a_destination_group() -> None:
    request = ReorderNavigationRequest(
        resource_type="category",
        resource_id=uuid4(),
        position=0,
        order_version="7",
    )

    assert request.category_id is None
    assert "category_id" not in request.model_fields_set


def test_channel_move_requires_an_explicit_group_including_general() -> None:
    resource_id = uuid4()

    general = ReorderNavigationRequest(
        resource_type="channel",
        resource_id=resource_id,
        category_id=None,
        position=1,
        order_version="7",
    )

    assert general.category_id is None
    with pytest.raises(ValidationError):
        ReorderNavigationRequest(
            resource_type="channel",
            resource_id=resource_id,
            position=1,
            order_version="7",
        )


@pytest.mark.parametrize(
    "payload",
    [
        {
            "resource_type": "category",
            "resource_id": str(uuid4()),
            "category_id": None,
            "position": 0,
            "order_version": "1",
        },
        {
            "resource_type": "channel",
            "resource_id": str(uuid4()),
            "category_id": None,
            "position": True,
            "order_version": "1",
        },
        {
            "resource_type": "category",
            "resource_id": str(uuid4()),
            "position": 0,
            "order_version": "01",
        },
        {
            "resource_type": "category",
            "resource_id": str(uuid4()),
            "position": 0,
            "order_version": "9223372036854775808",
        },
    ],
)
def test_rejects_ambiguous_or_lossy_ordering_values(payload: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        ReorderNavigationRequest.model_validate(payload)
