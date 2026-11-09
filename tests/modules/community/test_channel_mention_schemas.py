"""Unit tests for channel mention request, target, and decision schemas."""

from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.modules.community.channel_mention_schemas import (
    ChannelMentionDecisionRequest,
    ChannelMentionDecisionResponse,
    ChannelMentionRecipient,
    ChannelMentionTarget,
    ChannelMentionTargetDecision,
)


def test_channel_mention_target_user_requires_target_id() -> None:
    """A user target without a target_id must fail validation."""
    with pytest.raises(ValidationError) as exc:
        ChannelMentionTarget.model_validate({"kind": "user"})
    assert "target_id is required when kind is 'user'" in str(exc.value)


def test_channel_mention_target_role_requires_target_id() -> None:
    """A role target without a target_id must fail validation."""
    with pytest.raises(ValidationError) as exc:
        ChannelMentionTarget.model_validate({"kind": "role"})
    assert "target_id is required when kind is 'role'" in str(exc.value)


def test_channel_mention_target_everyone_forbids_target_id() -> None:
    """An everyone target with a target_id must fail validation."""
    with pytest.raises(ValidationError) as exc:
        ChannelMentionTarget.model_validate({"kind": "everyone", "target_id": uuid4()})
    assert "target_id must be omitted or null when kind is 'everyone'" in str(exc.value)


def test_channel_mention_target_extra_fields_forbidden() -> None:
    """Extra fields in a mention target must be rejected."""
    with pytest.raises(ValidationError):
        ChannelMentionTarget.model_validate({"kind": "everyone", "unexpected": "value"})


def test_channel_mention_request_deduplicates_targets_preserving_order() -> None:
    """Duplicate targets must be deduplicated preserving first appearance."""
    user_a = uuid4()
    user_b = uuid4()
    role_a = uuid4()

    request = ChannelMentionDecisionRequest(
        user_id=uuid4(),
        server_id=uuid4(),
        channel_id=uuid4(),
        targets=[
            ChannelMentionTarget(kind="user", target_id=user_a),
            ChannelMentionTarget(kind="role", target_id=role_a),
            ChannelMentionTarget(kind="user", target_id=user_b),
            ChannelMentionTarget(kind="user", target_id=user_a),
            ChannelMentionTarget(kind="everyone"),
            ChannelMentionTarget(kind="role", target_id=role_a),
            ChannelMentionTarget(kind="everyone"),
        ],
    )

    assert len(request.targets) == 4
    assert request.targets[0] == ChannelMentionTarget(kind="user", target_id=user_a)
    assert request.targets[1] == ChannelMentionTarget(kind="role", target_id=role_a)
    assert request.targets[2] == ChannelMentionTarget(kind="user", target_id=user_b)
    assert request.targets[3] == ChannelMentionTarget(kind="everyone")


def test_channel_mention_request_enforces_bounds() -> None:
    """A request with zero targets or more than 20 targets must fail validation."""
    with pytest.raises(ValidationError):
        ChannelMentionDecisionRequest(
            user_id=uuid4(),
            server_id=uuid4(),
            channel_id=uuid4(),
            targets=[],
        )

    targets_21 = [ChannelMentionTarget(kind="user", target_id=uuid4()) for _ in range(21)]
    with pytest.raises(ValidationError):
        ChannelMentionDecisionRequest(
            user_id=uuid4(),
            server_id=uuid4(),
            channel_id=uuid4(),
            targets=targets_21,
        )


def test_channel_mention_request_forbids_extra_fields() -> None:
    """Extra fields at the request root must be rejected."""
    with pytest.raises(ValidationError):
        ChannelMentionDecisionRequest.model_validate(
            {
                "user_id": str(uuid4()),
                "server_id": str(uuid4()),
                "channel_id": str(uuid4()),
                "targets": [{"kind": "everyone"}],
                "extra": True,
            }
        )


def test_channel_mention_response_serialization() -> None:
    """Response must serialize targets with decisions and recipient UUIDs."""
    user_id = uuid4()
    membership_id = uuid4()
    response = ChannelMentionDecisionResponse(
        targets=[
            ChannelMentionTargetDecision(kind="user", target_id=user_id, decision="allowed"),
            ChannelMentionTargetDecision(kind="everyone", target_id=None, decision="plain_text"),
        ],
        recipients=[ChannelMentionRecipient(user_id=user_id, membership_id=membership_id)],
    )
    dumped = response.model_dump(mode="json")
    assert dumped["targets"] == [
        {"kind": "user", "target_id": str(user_id), "decision": "allowed"},
        {"kind": "everyone", "target_id": None, "decision": "plain_text"},
    ]
    assert dumped["recipients"] == [{"user_id": str(user_id), "membership_id": str(membership_id)}]
