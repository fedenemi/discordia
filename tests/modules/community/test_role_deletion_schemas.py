"""Deletion carries only a strict optimistic role revision in its JSON body."""

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import DeleteRoleRequest


@pytest.mark.parametrize("version", [1, 7, 2**63 - 1])
def test_positive_signed_bigint_revision_round_trips(version):
    request = DeleteRoleRequest(version=version)
    assert request.model_dump(mode="json") == {"version": version}
    assert DeleteRoleRequest.model_validate_json(request.model_dump_json()) == request


@pytest.mark.parametrize(
    "version", [None, True, False, 0, -1, 2**63, 1.0, 1.5, "1", "wrong", [], {}]
)
def test_revision_has_strict_integer_type_and_bigint_bounds(version):
    with pytest.raises(ValidationError):
        DeleteRoleRequest.model_validate({"version": version})


@pytest.mark.parametrize("body", [{}, None, [], 1, "1"])
def test_revision_and_object_body_are_required(body):
    with pytest.raises(ValidationError):
        DeleteRoleRequest.model_validate(body)


@pytest.mark.parametrize(
    "extra", ["actor_id", "actor_user_id", "role_id", "server_id", "permissions", "request_id"]
)
def test_client_cannot_supply_identity_targets_or_unrelated_fields(extra):
    with pytest.raises(ValidationError):
        DeleteRoleRequest.model_validate({"version": 1, extra: None})
