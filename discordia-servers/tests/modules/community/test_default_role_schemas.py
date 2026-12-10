"""Default selection accepts one UUID and reuses the maintained role object."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.schemas import SelectDefaultRoleRequest


def test_required_target_uuid_accepts_json_and_typed_callers():
    target = uuid4()
    assert SelectDefaultRoleRequest(role_id=target).role_id == target
    request = SelectDefaultRoleRequest.model_validate_json('{"role_id":"' + str(target) + '"}')
    assert request.role_id == target
    assert request.model_dump(mode="json") == {"role_id": str(target)}


@pytest.mark.parametrize("body", [{}, {"role_id": None}, {"role_id": "not-a-uuid"}])
def test_target_is_required_and_cannot_be_unset(body):
    with pytest.raises(ValidationError):
        SelectDefaultRoleRequest.model_validate(body)


@pytest.mark.parametrize("target", [0, 1.0, True, [], {}, [str(uuid4())]])
def test_non_string_json_target_is_rejected(target):
    with pytest.raises(ValidationError):
        SelectDefaultRoleRequest.model_validate({"role_id": target})


@pytest.mark.parametrize(
    "extra",
    ["actor_user_id", "user_id", "permissions", "name", "is_default", "version", "request_id"],
)
def test_target_is_the_only_client_field(extra):
    with pytest.raises(ValidationError):
        SelectDefaultRoleRequest.model_validate({"role_id": str(uuid4()), extra: None})
