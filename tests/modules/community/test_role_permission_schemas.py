"""DIS-178 replacement bodies preserve explicit sets and exact bigint revisions."""

import json

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import ReplaceRolePermissionsRequest

PERMISSIONS = [
    "add_reactions",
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


@pytest.mark.parametrize("permissions", [[], PERMISSIONS] + [[p] for p in PERMISSIONS])
@pytest.mark.parametrize("version", [1, 2**53 + 1, 2**63 - 1])
def test_replacement_accepts_explicit_grants_and_exact_positive_bigint(permissions, version):
    request = ReplaceRolePermissionsRequest.model_validate_json(
        json.dumps({"permissions": permissions, "version": version})
    )
    assert request.permissions == permissions
    assert type(request.version) is int and request.version == version
    assert set(request.model_dump()) == {"permissions", "version"}


def test_replacement_canonicalizes_duplicate_and_reordered_input():
    request = ReplaceRolePermissionsRequest(
        permissions=["view_channels", "send_messages", "view_channels"], version=7
    )
    assert request.permissions == ["send_messages", "view_channels"]


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"permissions": []},
        {"version": 1},
        {"permissions": None, "version": 1},
        {"permissions": "view_channels", "version": 1},
        {"permissions": {}, "version": 1},
        {"permissions": True, "version": 1},
        {"permissions": [None], "version": 1},
        {"permissions": [1], "version": 1},
        {"permissions": ["Administrator"], "version": 1},
        {"permissions": ["root"], "version": 1},
        {"permissions": [], "version": None},
    ],
)
def test_required_array_and_allowlisted_names_are_not_coerced(body):
    with pytest.raises(ValidationError):
        ReplaceRolePermissionsRequest.model_validate_json(json.dumps(body))


@pytest.mark.parametrize("version", [0, -1, 2**63, -(2**63), True, False, "1", 1.0, 1.5, [], {}])
def test_version_rejects_coercion_and_values_outside_signed_bigint(version):
    with pytest.raises(ValidationError):
        ReplaceRolePermissionsRequest.model_validate_json(
            json.dumps({"permissions": [], "version": version})
        )


@pytest.mark.parametrize("field", ["actor_id", "actor_user_id", "user_id", "is_default", "name"])
def test_client_cannot_choose_actor_or_edit_other_role_fields(field):
    with pytest.raises(ValidationError):
        ReplaceRolePermissionsRequest.model_validate(
            {"permissions": [], "version": 1, field: "unexpected"}
        )


@pytest.mark.parametrize("body", [None, [], "permissions", True, 1])
def test_body_requires_a_json_object(body):
    with pytest.raises(ValidationError):
        ReplaceRolePermissionsRequest.model_validate_json(json.dumps(body))
