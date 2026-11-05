"""The common v1 role shape and create/catalog transport contract (AC1, AC2, AC4)."""

from uuid import UUID, uuid4

import pytest
from pydantic import ValidationError

from app.modules.community import schemas
from app.modules.community.schemas import (
    CreateRoleRequest,
    ReorderRoleRequest,
    RoleListQuery,
    RoleListResponse,
    RoleResponse,
)

BASELINE = ["connect_voice", "create_invites", "send_messages", "speak", "view_channels"]
PERMISSIONS = [
    "administrator",
    "ban_members",
    "connect_voice",
    "create_invites",
    "manage_channels",
    "manage_messages",
    "manage_roles",
    "send_messages",
    "speak",
    "view_channels",
]


def role_payload(**changes):
    payload = {
        "id": str(uuid4()),
        "server_id": str(uuid4()),
        "name": "Member",
        "permissions": BASELINE,
        "hierarchy_position": 0,
        "version": 1,
        "is_default": True,
    }
    return payload | changes


@pytest.mark.parametrize("name", ["Study Rooms", "Mixed CASE  internal", "Equipo ñ", "Member"])
def test_name_trims_printable_outer_spaces_and_preserves_visible_text(name):
    assert CreateRoleRequest(name=f"  {name}  ").name == name


def test_name_length_is_measured_after_trimming():
    assert CreateRoleRequest(name="  " + "A" * 100 + "  ").name == "A" * 100
    with pytest.raises(ValidationError):
        CreateRoleRequest(name="  " + "A" * 101 + "  ")


@pytest.mark.parametrize("name", ["", "   ", None, 1, True, [], {}, ["Member"]])
def test_name_requires_a_nonblank_string(name):
    with pytest.raises(ValidationError):
        CreateRoleRequest.model_validate({"name": name})


@pytest.mark.parametrize("control", ["\x00", "\n", "\t", "\r", "\u200b", "\x7f", "\u00a0"])
@pytest.mark.parametrize("pattern", ["{}Study", "Study{}", "Stu{}dy"])
def test_nonprintable_characters_are_rejected_before_trimming(control, pattern):
    with pytest.raises(ValidationError):
        CreateRoleRequest(name=pattern.format(control))


@pytest.mark.parametrize(
    "field",
    [
        "actor_user_id",
        "user_id",
        "permissions",
        "hierarchy_position",
        "position",
        "is_default",
        "default_role_id",
        "request_id",
        "version",
    ],
)
def test_create_accepts_only_name(field):
    with pytest.raises(ValidationError):
        CreateRoleRequest.model_validate({"name": "Study", field: None})


def test_name_is_required():
    with pytest.raises(ValidationError):
        CreateRoleRequest.model_validate({})


@pytest.mark.parametrize("permissions", [BASELINE, [], ["administrator"], PERMISSIONS])
def test_complete_common_role_examples(permissions):
    payload = role_payload(permissions=permissions, version=2**53 + 1)
    response = RoleResponse.model_validate(payload)
    assert response.model_dump(mode="json") == payload
    assert type(response.version) is int
    assert set(RoleResponse.model_fields) == set(payload)


@pytest.mark.parametrize("field", list(role_payload()))
def test_every_common_field_is_required(field):
    payload = role_payload()
    del payload[field]
    with pytest.raises(ValidationError):
        RoleResponse.model_validate(payload)


@pytest.mark.parametrize("version", [0, -1, 1.5, 1.0, "1", True])
def test_version_is_a_strict_positive_integer(version):
    with pytest.raises(ValidationError):
        RoleResponse.model_validate(role_payload(version=version))


def test_negative_position_and_unknown_permissions_are_invalid():
    for changes in [{"hierarchy_position": -1}, {"permissions": ["root"]}]:
        with pytest.raises(ValidationError):
            RoleResponse.model_validate(role_payload(**changes))


def test_catalog_defaults_and_envelope():
    query = RoleListQuery()
    assert query.limit == 50 and query.cursor is None
    page = RoleListResponse(roles=[], access_version="7", next_cursor=None)
    assert page.model_dump(mode="json") == {
        "roles": [],
        "access_version": "7",
        "next_cursor": None,
    }


def test_reorder_request_accepts_relative_target_and_strict_access_revision():
    role_id, before_role_id = uuid4(), uuid4()
    request = ReorderRoleRequest(
        role_id=role_id,
        before_role_id=before_role_id,
        access_version="9007199254740993",
    )
    assert request.role_id == role_id and request.before_role_id == before_role_id
    assert request.access_version == "9007199254740993"
    assert ReorderRoleRequest(role_id=role_id, access_version="1").before_role_id is None


@pytest.mark.parametrize(
    "payload",
    [
        {"role_id": "invalid", "access_version": "1"},
        {"role_id": str(uuid4()), "access_version": 1},
        {"role_id": str(uuid4()), "access_version": "01"},
        {"role_id": str(uuid4()), "access_version": "1", "actor_id": str(uuid4())},
    ],
)
def test_reorder_request_rejects_invalid_or_private_input(payload):
    with pytest.raises(ValidationError):
        ReorderRoleRequest.model_validate(payload)


def test_reorder_request_rejects_its_target_as_reference():
    role_id = uuid4()
    with pytest.raises(ValidationError):
        ReorderRoleRequest(role_id=role_id, before_role_id=role_id, access_version="1")


@pytest.mark.parametrize("limit", [1, 50, 100])
def test_catalog_accepts_bounded_limits_and_uuid_anchor(limit):
    cursor = uuid4()
    query = RoleListQuery(limit=limit, cursor=str(cursor))
    assert query.limit == limit and query.cursor == cursor


@pytest.mark.parametrize("changes", [{"limit": 0}, {"limit": 101}, {"cursor": "invalid"}])
def test_catalog_rejects_invalid_query(changes):
    with pytest.raises(ValidationError):
        RoleListQuery.model_validate(changes)


def assignment_payload(**changes):
    return {
        "server_id": str(uuid4()),
        "membership_id": str(uuid4()),
        "role_id": str(uuid4()),
        "assigned": True,
        "access_version": 1,
    } | changes


@pytest.mark.parametrize("assigned", [True, False])
@pytest.mark.parametrize("version", [1, 2**53 + 1, 2**63 - 1])
def test_assignment_response_is_exact_and_preserves_large_committed_counter(assigned, version):
    payload = assignment_payload(assigned=assigned, access_version=version)
    response = schemas.MemberRoleResponse.model_validate(payload)
    assert response.model_dump(mode="json") == payload
    assert set(schemas.MemberRoleResponse.model_fields) == set(payload)
    assert type(response.assigned) is bool and type(response.access_version) is int
    assert all(
        isinstance(getattr(response, field), UUID)
        for field in ("server_id", "membership_id", "role_id")
    )


@pytest.mark.parametrize("field", list(assignment_payload()))
def test_every_assignment_response_field_is_required(field):
    payload = assignment_payload()
    del payload[field]
    with pytest.raises(ValidationError):
        schemas.MemberRoleResponse.model_validate(payload)


@pytest.mark.parametrize("version", [0, -1, 2**63, True, "1", 1.0, 1.5])
def test_assignment_counter_requires_positive_signed_bigint(version):
    with pytest.raises(ValidationError):
        schemas.MemberRoleResponse.model_validate(assignment_payload(access_version=version))


@pytest.mark.parametrize("assigned", [0, 1, "true", "false", None])
def test_assignment_state_is_a_strict_boolean(assigned):
    with pytest.raises(ValidationError):
        schemas.MemberRoleResponse.model_validate(assignment_payload(assigned=assigned))


@pytest.mark.parametrize("field", ["server_id", "membership_id", "role_id"])
def test_assignment_response_requires_uuid_resource_identifiers(field):
    with pytest.raises(ValidationError):
        schemas.MemberRoleResponse.model_validate(assignment_payload(**{field: "not-a-uuid"}))
