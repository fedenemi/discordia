"""Mention policy tests share mocked boundaries; PostgreSQL tests own identity lookup evidence."""

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.modules.community import service
from app.modules.community.access_repository import ChannelMentionAuthorAccessResult
from app.modules.community.channel_mention_schemas import (
    ChannelMentionDecisionRequest,
    ChannelMentionRecipient,
    ChannelMentionTarget,
)


@pytest.fixture
def decisions(monkeypatch):
    dependencies = {}
    for name, value in {
        "find_channel_mention_author_access": None,
        "find_visible_member_user_ids": set(),
        "find_server_role_ids": set(),
        "find_role_mention_candidate_user_ids": {},
        "find_everyone_mention_candidate_user_ids": [],
    }.items():
        dependencies[name] = AsyncMock(return_value=value)
        monkeypatch.setattr(service, name, dependencies[name])
    memberships = {}

    async def resolve_memberships(session, *, server_id, user_ids):
        return [
            ChannelMentionRecipient(
                user_id=user, membership_id=memberships.setdefault(user, uuid4())
            )
            for user in sorted(user_ids)
        ]

    dependencies["find_mention_recipient_memberships"] = AsyncMock(side_effect=resolve_memberships)
    monkeypatch.setattr(
        service,
        "find_mention_recipient_memberships",
        dependencies["find_mention_recipient_memberships"],
    )
    return SimpleNamespace(mocks=dependencies, memberships=memberships)


async def evaluate(decisions, targets, *, can_mass=False, denied=False):
    request = ChannelMentionDecisionRequest(
        user_id=uuid4(), server_id=uuid4(), channel_id=uuid4(), targets=targets
    )
    decisions.mocks["find_channel_mention_author_access"].return_value = (
        None
        if denied
        else ChannelMentionAuthorAccessResult(
            server_id=request.server_id, membership_id=uuid4(), can_mention_everyone=can_mass
        )
    )
    return await service.get_channel_mention_decisions(AsyncMock(), request)


async def test_mention_evaluation_returns_none_when_author_cannot_send(decisions):
    assert await evaluate(decisions, [ChannelMentionTarget(kind="everyone")], denied=True) is None
    decisions.mocks["find_mention_recipient_memberships"].assert_not_awaited()


@pytest.mark.parametrize("with_mass_targets", [False, True])
async def test_user_visibility_and_absent_mass_permission(decisions, with_mass_targets):
    visible, hidden, role = uuid4(), uuid4(), uuid4()
    decisions.mocks["find_visible_member_user_ids"].return_value = {visible}
    targets = [
        ChannelMentionTarget(kind="user", target_id=visible),
        ChannelMentionTarget(kind="user", target_id=hidden),
    ]
    if with_mass_targets:
        targets += [
            ChannelMentionTarget(kind="role", target_id=role),
            ChannelMentionTarget(kind="everyone"),
        ]
    response = await evaluate(decisions, targets)
    assert [t.decision for t in response.targets] == ["allowed"] + ["plain_text"] * (
        len(targets) - 1
    )
    assert response.recipients == [
        ChannelMentionRecipient(user_id=visible, membership_id=decisions.memberships[visible])
    ]
    decisions.mocks["find_role_mention_candidate_user_ids"].assert_not_awaited()


async def test_authorized_mass_mentions_expand_and_deduplicate_memberships(decisions):
    a, b, role = uuid4(), uuid4(), uuid4()
    decisions.mocks["find_server_role_ids"].return_value = {role}
    decisions.mocks["find_role_mention_candidate_user_ids"].return_value = {role: [a]}
    decisions.mocks["find_everyone_mention_candidate_user_ids"].return_value = [a, b]
    response = await evaluate(
        decisions,
        [ChannelMentionTarget(kind="role", target_id=role), ChannelMentionTarget(kind="everyone")],
        can_mass=True,
    )
    assert [t.decision for t in response.targets] == ["allowed", "allowed"]
    assert [r.user_id for r in response.recipients] == sorted([a, b])
    assert all(r.membership_id == decisions.memberships[r.user_id] for r in response.recipients)
    decisions.mocks["find_mention_recipient_memberships"].assert_awaited_once()


@pytest.mark.parametrize("valid", [True, False])
async def test_role_mention_with_zero_members_or_foreign_role(decisions, valid):
    role = uuid4()
    decisions.mocks["find_server_role_ids"].return_value = {role} if valid else set()
    response = await evaluate(
        decisions, [ChannelMentionTarget(kind="role", target_id=role)], can_mass=True
    )
    assert response.targets[0].decision == ("allowed" if valid else "plain_text")
    assert response.recipients == []


async def test_mass_mention_exceeding_union_limit_degrades_and_continues(decisions):
    user, small_user, large, small = [uuid4() for _ in range(4)]
    decisions.mocks["find_visible_member_user_ids"].return_value = {user}
    decisions.mocks["find_server_role_ids"].return_value = {large, small}
    decisions.mocks["find_role_mention_candidate_user_ids"].return_value = {
        large: [uuid4() for _ in range(1000)],
        small: [small_user],
    }
    response = await evaluate(
        decisions,
        [
            ChannelMentionTarget(kind="user", target_id=user),
            ChannelMentionTarget(kind="role", target_id=large),
            ChannelMentionTarget(kind="role", target_id=small),
        ],
        can_mass=True,
    )
    assert [t.decision for t in response.targets] == ["allowed", "plain_text", "allowed"]
    assert {r.user_id for r in response.recipients} == {user, small_user}


async def test_mass_mention_hitting_candidate_cap_degrades(decisions):
    decisions.mocks["find_everyone_mention_candidate_user_ids"].return_value = [
        uuid4() for _ in range(1001)
    ]
    response = await evaluate(decisions, [ChannelMentionTarget(kind="everyone")], can_mass=True)
    assert response.targets[0].decision == "plain_text"
    assert response.recipients == []
