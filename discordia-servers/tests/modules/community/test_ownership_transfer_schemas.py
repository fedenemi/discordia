"""Ownership-transfer bodies expose only membership targets and terminal decisions."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.ownership_transfer_schemas import (
    CreateOwnershipTransferRequest,
    OwnershipTransferResponse,
    ResolveOwnershipTransferRequest,
)


def test_proposal_requires_one_membership_incarnation() -> None:
    membership_id = uuid4()

    request = CreateOwnershipTransferRequest(target_membership_id=membership_id)

    assert request.model_dump(mode="json") == {"target_membership_id": str(membership_id)}


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"target_membership_id": "not-a-uuid"},
        {"target_membership_id": None},
        {"target_membership_id": str(uuid4()), "to_user_id": str(uuid4())},
        {"target_membership_id": str(uuid4()), "actor_user_id": str(uuid4())},
    ],
)
def test_proposal_rejects_missing_invalid_or_client_owned_identity(body) -> None:
    with pytest.raises(ValidationError):
        CreateOwnershipTransferRequest.model_validate(body)


@pytest.mark.parametrize("decision", ["accepted", "rejected"])
def test_resolution_accepts_only_public_terminal_decisions(decision) -> None:
    request = ResolveOwnershipTransferRequest(decision=decision)

    assert request.model_dump(mode="json") == {"decision": decision}


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"decision": "pending"},
        {"decision": "cancelled"},
        {"decision": "accepted", "resolved_at": datetime.now(UTC).isoformat()},
        {"decision": 1},
        None,
        [],
    ],
)
def test_resolution_rejects_non_decisions_and_server_owned_fields(body) -> None:
    with pytest.raises(ValidationError):
        ResolveOwnershipTransferRequest.model_validate(body)


@pytest.mark.parametrize("status", ["pending", "accepted", "rejected", "cancelled"])
def test_response_retains_participants_and_audit_for_every_public_status(status) -> None:
    created_at = datetime.now(UTC)
    resolved_at = None if status == "pending" else created_at
    values = {
        "id": uuid4(),
        "server_id": uuid4(),
        "from_user_id": uuid4(),
        "to_user_id": uuid4(),
        "target_membership_id": uuid4(),
        "status": status,
        "created_at": created_at,
        "resolved_at": resolved_at,
    }

    response = OwnershipTransferResponse.model_validate(values)

    assert response.model_dump(mode="json") == {
        **{key: str(value) for key, value in values.items() if key.endswith("_id") or key == "id"},
        "status": status,
        "created_at": created_at.isoformat().replace("+00:00", "Z"),
        "resolved_at": (
            resolved_at.isoformat().replace("+00:00", "Z") if resolved_at is not None else None
        ),
    }
