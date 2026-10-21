"""Exact privileged read transport and bounded, lossless continuation declarations."""

import base64
import json
from dataclasses import replace
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community import schemas

ELIGIBILITY = {
    "add_reactions",
    "ban_members",
    "connect_voice",
    "create_invites",
    "manage_channels",
    "manage_messages",
    "manage_roles",
    "send_messages",
    "speak",
    "view_channels",
}
PRESENTATION_FIELDS = {
    "scope",
    "explicit_grants",
    "is_owner",
    "is_administrator",
    "eligibility",
    "restricted_permissions",
    "mute_expires_at",
    "evaluated_at",
}
MEMBER_FIELDS = {"membership_id", "user_id"}
PAGE_FIELDS = {"server_id", "access_version", "members", "next_cursor"}
SNAPSHOT_FIELDS = {
    "server_id",
    "membership_id",
    "user_id",
    "access_version",
    "assigned_role_ids",
    "permission_presentation",
    "next_cursor",
}


def presentation():
    return {
        "scope": "server",
        "explicit_grants": [],
        "is_owner": False,
        "is_administrator": False,
        "eligibility": dict.fromkeys(ELIGIBILITY, False),
        "restricted_permissions": [],
        "mute_expires_at": None,
        "evaluated_at": datetime.now(UTC),
    }


def snapshot(version="1"):
    return dict(
        server_id=uuid4(),
        membership_id=uuid4(),
        user_id=uuid4(),
        access_version=version,
        assigned_role_ids=[],
        permission_presentation=presentation(),
        next_cursor=None,
    )


@pytest.mark.parametrize("version", ["1", str(2**53), str(2**63 - 1)])
def test_exact_decimal_revisions_and_required_nullable_fields(version):
    result = schemas.MemberRoleSnapshotPage(**snapshot(version))
    data = result.model_dump(mode="json")
    assert set(data) == SNAPSHOT_FIELDS and data["access_version"] == version
    assert type(data["access_version"]) is str
    assert data["assigned_role_ids"] == [] and data["next_cursor"] is None
    assert set(data["permission_presentation"]) == PRESENTATION_FIELDS
    assert set(data["permission_presentation"]["eligibility"]) == ELIGIBILITY
    member = dict(membership_id=uuid4(), user_id=uuid4())
    page = schemas.RoleManagementMemberPage(
        server_id=uuid4(),
        access_version=version,
        members=[member],
        next_cursor=None,
    ).model_dump(mode="json")
    assert set(page) == PAGE_FIELDS and set(page["members"][0]) == MEMBER_FIELDS


@pytest.mark.parametrize(
    "version",
    [
        "0",
        "-1",
        "+1",
        "01",
        "1.0",
        " 1",
        "1 ",
        "",
        str(2**63),
        1,
        True,
        1.0,
    ],
)
def test_invalid_read_revision_never_coerces_or_rounds(version):
    with pytest.raises(ValidationError):
        schemas.MemberRoleSnapshotPage(**snapshot(version))
    with pytest.raises(ValidationError):
        schemas.RoleManagementMemberPage(
            server_id=uuid4(),
            access_version=version,
            members=[],
            next_cursor=None,
        )


@pytest.mark.parametrize("extra", ["email", "reason", "assigned_at", "account_status"])
def test_private_fields_cannot_enter_read_shapes(extra):
    with pytest.raises(ValidationError):
        schemas.RoleManagementMember(membership_id=uuid4(), user_id=uuid4(), **{extra: "private"})
    with pytest.raises(ValidationError):
        schemas.MemberPermissionPresentation(**presentation(), **{extra: "private"})


@pytest.mark.parametrize(
    "change",
    [
        {"scope": "channel"},
        {"explicit_grants": ["unknown"]},
        {"restricted_permissions": ["manage_roles"]},
        {"is_owner": "true"},
        {"eligibility": {"send_messages": True}},
        {"eligibility": dict.fromkeys(ELIGIBILITY | {"administrator"}, False)},
        {"eligibility": dict.fromkeys(ELIGIBILITY, "false")},
        {"evaluated_at": datetime(2026, 1, 1)},
    ],
)
def test_fixed_presentation_vocabulary_and_aware_time(change):
    with pytest.raises(ValidationError):
        schemas.MemberPermissionPresentation(**(presentation() | change))


@pytest.mark.parametrize("limit", [1, 50, 100])
def test_read_query_limits(limit):
    assert schemas.MemberReadQuery(limit=limit).limit == limit
    assert schemas.MemberReadQuery().limit == 50


@pytest.mark.parametrize(
    "query", [{"limit": 0}, {"limit": 101}, {"cursor": ""}, {"cursor": "x" * 513}]
)
def test_query_bounds(query):
    with pytest.raises(ValidationError):
        schemas.MemberReadQuery(**query)


def cursor(kind="members"):
    return schemas.MemberReadCursor(
        kind=kind,
        server_id=uuid4(),
        actor_membership_id=uuid4(),
        access_version="1",
        anchor_id=uuid4(),
        membership_id=None if kind == "members" else uuid4(),
    )


@pytest.mark.parametrize("kind", ["members", "member_roles"])
@pytest.mark.parametrize("version", ["1", str(2**53), str(2**63 - 1)])
def test_cursor_round_trip_has_scope_actor_incarnation_and_exact_revision(kind, version):
    value = replace(cursor(kind), access_version=version)
    encoded = schemas.encode_member_read_cursor(value)
    assert isinstance(encoded, str) and 0 < len(encoded) <= 512
    assert schemas.decode_member_read_cursor(encoded) == value


@pytest.mark.parametrize("version", ["0", "+1", "01", "1.0", " 1", "1 ", "-1", str(2**63), 1, True])
def test_cursor_revision_rejects_invalid_forms(version):
    with pytest.raises(ValueError):
        # Encoding validates the same contract as decoding; no unsafe cursor can be emitted.
        schemas.encode_member_read_cursor(replace(cursor(), access_version=version))


@pytest.mark.parametrize("value", ["", "invalid", "v99.e30", "v1.!", "v1.e30", "x" * 513])
def test_malformed_or_unknown_cursor_is_safe(value):
    with pytest.raises(ValueError):
        schemas.decode_member_read_cursor(value)


@pytest.mark.parametrize(
    "version",
    [
        "0",
        "-1",
        "+1",
        "01",
        "1.0",
        " 1",
        "1 ",
        str(2**63),
        1,
        True,
    ],
)
def test_wire_cursor_revision_validation_is_independent_of_encoder(version):
    payload = dict(
        kind="members",
        server_id=str(uuid4()),
        actor_membership_id=str(uuid4()),
        access_version=version,
        anchor_id=str(uuid4()),
        membership_id=None,
    )
    encoded = "v1." + base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    with pytest.raises(ValueError):
        schemas.decode_member_read_cursor(encoded)


@pytest.mark.parametrize(
    "change",
    [
        {"kind": "catalog"},
        {"server_id": "bad"},
        {"anchor_id": "bad"},
        {"actor_membership_id": "bad"},
        {"membership_id": str(uuid4())},
        {"kind": "member_roles", "membership_id": None},
        {"extra": "ignored?"},
    ],
)
def test_wire_cursor_shape_is_versioned_and_strict(change):
    payload = (
        dict(
            kind="members",
            server_id=str(uuid4()),
            actor_membership_id=str(uuid4()),
            access_version="1",
            anchor_id=str(uuid4()),
            membership_id=None,
        )
        | change
    )
    encoded = "v1." + base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    with pytest.raises(ValueError):
        schemas.decode_member_read_cursor(encoded)


def test_public_arrays_and_ids_are_bounded_and_validated():
    with pytest.raises(ValidationError):
        schemas.MemberRoleSnapshotPage(**(snapshot() | {"assigned_role_ids": [uuid4()] * 101}))
    with pytest.raises(ValidationError):
        schemas.MemberRoleSnapshotPage(**(snapshot() | {"assigned_role_ids": ["not-a-uuid"]}))
    with pytest.raises(ValidationError):
        schemas.RoleManagementMemberPage(
            server_id=uuid4(),
            access_version="1",
            next_cursor=None,
            members=[dict(membership_id=uuid4(), user_id=uuid4())] * 101,
        )


def test_member_presentation_accepts_the_complete_eleven_permission_catalog():
    data = presentation()
    data["explicit_grants"] = [
        "add_reactions",
        "administrator",
        *sorted(ELIGIBILITY - {"add_reactions"}),
    ]
    result = schemas.MemberPermissionPresentation(**data)
    assert len(result.explicit_grants) == 11
    assert result.explicit_grants[0] == "add_reactions"
