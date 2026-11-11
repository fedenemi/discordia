"""Unit tests for mention token extraction, deduplication, and edit intersection."""

from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest

from app.modules.messages.mentions import (
    MAX_DISTINCT_MENTION_TARGETS,
    ChannelMentionDecisionResult,
    MentionLimitExceededError,
    MentionsUnavailableError,
    MentionTarget,
    MentionTargetDecision,
    extract_mention_targets,
    intersect_mentions,
)
from app.modules.messages.service import MessageService
from tests.mention_fixtures import recipient


def test_extract_user_mention() -> None:
    target_id = uuid4()
    content = f"Hello <@{target_id}> how are you?"
    targets = extract_mention_targets(content)
    assert len(targets) == 1
    assert targets[0] == MentionTarget(kind="user", target_id=target_id)


def test_extract_role_mention() -> None:
    target_id = uuid4()
    content = f"Alert <@&{target_id}> please respond"
    targets = extract_mention_targets(content)
    assert len(targets) == 1
    assert targets[0] == MentionTarget(kind="role", target_id=target_id)


def test_extract_everyone_mention() -> None:
    content = "Attention @everyone this is an announcement"
    targets = extract_mention_targets(content)
    assert len(targets) == 1
    assert targets[0] == MentionTarget(kind="everyone", target_id=None)


def test_extract_everyone_boundary_exclusions() -> None:
    # Excluded forms
    assert extract_mention_targets("correo@everyone.com") == []
    assert extract_mention_targets("@@everyone") == []
    assert extract_mention_targets("user@everyone") == []
    assert extract_mention_targets("hello @everyone.com") == []
    assert extract_mention_targets("@Everyone") == []
    assert extract_mention_targets("@EVERYONE") == []
    assert extract_mention_targets("@everyone123") == []
    assert extract_mention_targets("@everyone_role") == []

    # Valid independent words
    assert len(extract_mention_targets("@everyone")) == 1
    assert len(extract_mention_targets("hello @everyone!")) == 1
    assert len(extract_mention_targets("hello @everyone.")) == 1
    assert len(extract_mention_targets("(@everyone)")) == 1
    assert len(extract_mention_targets("hey, @everyone, look")) == 1


def test_extract_malformed_tokens_ignored() -> None:
    assert extract_mention_targets("<@not-a-uuid>") == []
    assert extract_mention_targets("<@&not-a-uuid>") == []
    assert extract_mention_targets("<@>") == []
    assert extract_mention_targets("<@&>") == []
    # Uppercase UUID should be treated as text
    upper_uuid = str(uuid4()).upper()
    assert extract_mention_targets(f"<@{upper_uuid}>") == []


def test_extract_preserves_order_and_deduplicates() -> None:
    u1 = UUID("11111111-1111-4111-8111-111111111111")
    r1 = UUID("22222222-2222-4222-8222-222222222222")
    u2 = UUID("33333333-3333-4333-8333-333333333333")

    content = f"<@{u1}> @everyone <@&{r1}> <@{u1}> @everyone <@{u2}>"
    targets = extract_mention_targets(content)

    assert targets == [
        MentionTarget(kind="user", target_id=u1),
        MentionTarget(kind="everyone", target_id=None),
        MentionTarget(kind="role", target_id=r1),
        MentionTarget(kind="user", target_id=u2),
    ]


def test_extract_distinct_target_limit() -> None:
    # 20 distinct targets is allowed
    targets_20 = [f"<@{uuid4()}>" for _ in range(MAX_DISTINCT_MENTION_TARGETS)]
    content = " ".join(targets_20)
    assert len(extract_mention_targets(content)) == 20

    # 21 distinct targets raises MentionLimitExceededError
    targets_21 = targets_20 + [f"<@{uuid4()}>"]
    content_21 = " ".join(targets_21)
    with pytest.raises(MentionLimitExceededError) as exc_info:
        extract_mention_targets(content_21)
    assert "Message exceeds maximum of 20 distinct mention targets" in str(exc_info.value)


def test_extract_duplicate_targets_do_not_exceed_limit() -> None:
    u = uuid4()
    # 50 repeats of the same target
    content = " ".join([f"<@{u}>"] * 50)
    targets = extract_mention_targets(content)
    assert len(targets) == 1
    assert targets[0] == MentionTarget(kind="user", target_id=u)


def test_intersect_mentions_preserves_only_approved_and_present() -> None:
    u1 = UUID("11111111-1111-4111-8111-111111111111")
    u2 = UUID("22222222-2222-4222-8222-222222222222")
    r1 = UUID("33333333-3333-4333-8333-333333333333")

    approved = [
        {"kind": "user", "target_id": u1},
        {"kind": "role", "target_id": r1},
        {"kind": "everyone", "target_id": None},
    ]

    # Edit retains u1 and everyone, removes r1, and adds u2 (which was not in approved)
    new_content = f"New text <@{u2}> @everyone <@{u1}>"
    retained = intersect_mentions(approved, new_content)

    assert retained == [
        {"kind": "everyone", "target_id": None},
        {"kind": "user", "target_id": u1},
    ]


def test_intersect_mentions_empty_when_no_approved() -> None:
    new_content = f"Hello <@{uuid4()}> @everyone"
    assert intersect_mentions([], new_content) == []


def test_intersect_mentions_empty_when_all_removed() -> None:
    u = uuid4()
    approved = [{"kind": "user", "target_id": u}]
    assert intersect_mentions(approved, "No mentions here") == []


def test_intersect_mentions_with_more_than_twenty_tokens_does_not_enforce_limit() -> None:
    u = uuid4()
    approved = [{"kind": "user", "target_id": u}]

    # Create content with 25 tokens including the approved one
    tokens = [f"<@{uuid4()}>" for _ in range(24)]
    tokens.append(f"<@{u}>")
    new_content = " ".join(tokens)

    # Intersecting on edit must not enforce the 20-target send limit
    result = intersect_mentions(approved, new_content)
    assert result == [{"kind": "user", "target_id": u}]


@pytest.mark.asyncio
async def test_resolve_mentions_no_tokens() -> None:
    provider = AsyncMock()
    service = MessageService(repository=AsyncMock(), mentions_provider=provider)

    mentions, recipients = await service.resolve_mentions(
        uuid4(), uuid4(), uuid4(), "Plain message with no mentions"
    )
    assert mentions == []
    assert recipients == []
    provider.get_mention_decisions.assert_not_awaited()


@pytest.mark.asyncio
async def test_resolve_mentions_allowed_and_plain_text() -> None:
    u = uuid4()
    r = uuid4()
    recip = uuid4()

    provider = AsyncMock()
    provider.get_mention_decisions = AsyncMock(
        return_value=ChannelMentionDecisionResult(
            targets=[
                MentionTargetDecision(kind="user", target_id=u, decision="allowed"),
                MentionTargetDecision(kind="role", target_id=r, decision="plain_text"),
                MentionTargetDecision(kind="everyone", target_id=None, decision="allowed"),
            ],
            recipients=[recipient(recip)],
        )
    )
    service = MessageService(repository=AsyncMock(), mentions_provider=provider)

    content = f"Hey <@{u}> look at <@&{r}> and @everyone"
    mentions, recipients = await service.resolve_mentions(uuid4(), uuid4(), uuid4(), content)

    assert len(mentions) == 2
    assert mentions[0].kind == "user"
    assert mentions[0].target_id == u
    assert mentions[1].kind == "everyone"
    assert mentions[1].target_id is None
    assert [r.user_id for r in recipients] == [recip]


@pytest.mark.asyncio
async def test_resolve_mentions_provider_none_raises_unavailable() -> None:
    service = MessageService(repository=AsyncMock(), mentions_provider=None)
    with pytest.raises(MentionsUnavailableError):
        await service.resolve_mentions(uuid4(), uuid4(), uuid4(), f"Hello <@{uuid4()}>")
