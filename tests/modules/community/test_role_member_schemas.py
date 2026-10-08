"""The enumeration contract contains references only and bounds every page."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import (
    RoleMemberListQuery,
    RoleMemberListResponse,
    RoleMemberResponse,
)


def test_exact_reference_shape_and_empty_envelope():
    payload = {"membership_id": str(uuid4()), "user_id": str(uuid4())}
    item = RoleMemberResponse.model_validate(payload)
    assert item.model_dump(mode="json") == payload
    assert set(RoleMemberResponse.model_fields) == set(payload)
    assert RoleMemberListResponse(members=[], next_cursor=None).model_dump(mode="json") == {
        "members": [],
        "next_cursor": None,
    }
    assert set(RoleMemberListResponse.model_fields) == {"members", "next_cursor"}


@pytest.mark.parametrize("field", ["membership_id", "user_id"])
@pytest.mark.parametrize("invalid", [None, "wrong"])
def test_reference_identifiers_are_required_uuids(field, invalid):
    with pytest.raises(ValidationError):
        RoleMemberResponse.model_validate(
            {"membership_id": uuid4(), "user_id": uuid4(), field: invalid}
        )
    with pytest.raises(ValidationError):
        RoleMemberResponse.model_validate(
            {name: uuid4() for name in ("membership_id", "user_id") if name != field}
        )


@pytest.mark.parametrize("field", ["assigned_at", "assigned_by_user_id", "email", "permissions"])
def test_private_or_audit_fields_are_not_part_of_the_transport_contract(field):
    with pytest.raises(ValidationError):
        RoleMemberResponse.model_validate(
            {"membership_id": uuid4(), "user_id": uuid4(), field: None}
        )


def test_default_query_and_continuation_response():
    query = RoleMemberListQuery()
    assert query.limit == 50 and query.cursor is None
    member = RoleMemberResponse(membership_id=uuid4(), user_id=uuid4())
    page = RoleMemberListResponse(members=[member], next_cursor=member.membership_id)
    assert page.model_dump(mode="json") == {
        "members": [member.model_dump(mode="json")],
        "next_cursor": str(member.membership_id),
    }


@pytest.mark.parametrize("limit", [1, 50, 100])
def test_query_bounds_and_uuid_anchor(limit):
    anchor = uuid4()
    query = RoleMemberListQuery(limit=limit, cursor=str(anchor))
    assert query.limit == limit and query.cursor == anchor


@pytest.mark.parametrize(
    "changes",
    [
        {"limit": 0},
        {"limit": 101},
        {"limit": "wrong"},
        {"limit": 1.5},
        {"cursor": "wrong"},
        {"actor_user_id": uuid4()},
        {"user_id": uuid4()},
        {"offset": 1},
    ],
)
def test_invalid_and_unknown_query_values_are_rejected(changes):
    with pytest.raises(ValidationError):
        RoleMemberListQuery.model_validate(changes)
