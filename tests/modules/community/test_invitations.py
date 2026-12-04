"""Policy checks for invitation deadlines, authorization and secret delivery."""

import base64
import hashlib
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import pytest

from app.modules.community.invitations import (
    InvalidInvitationExpiryError,
    InvitationActor,
    InvitationDetails,
    InvitationLinksDisabledError,
    InvitationService,
    InvitationUnavailableError,
)

NOW = datetime(2026, 9, 22, 12, tzinfo=UTC)


def details(**changes) -> InvitationDetails:
    return replace(
        InvitationDetails(uuid4(), uuid4(), uuid4(), NOW, None, None, 0, None), **changes
    )


@pytest.mark.parametrize(
    ("changes", "active"),
    [
        ({}, True),
        ({"expires_at": NOW + timedelta(microseconds=1)}, True),
        ({"expires_at": NOW}, False),
        ({"expires_at": NOW - timedelta(microseconds=1)}, False),
        ({"max_uses": 1}, True),
        ({"max_uses": 1, "use_count": 1}, False),
        ({"use_count": 1000}, True),
        ({"revoked_at": NOW}, False),
    ],
)
def test_active_state_has_exact_boundaries(changes, active) -> None:
    assert details(**changes).is_active(NOW) is active


async def test_creation_hashes_decoded_entropy_and_returns_only_after_commit() -> None:
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = InvitationActor(False, False, True)
    invitation = details()
    repo.insert.return_value = invitation
    service = InvitationService(repo, "https://app.example/invite", clock=lambda: NOW)

    result = await service.create(
        invitation.server_id, invitation.created_by_user_id, expires_at=None, max_uses=None
    )

    url = urlsplit(result.invite_url)
    token = parse_qs(url.fragment)["token"][0]
    raw = base64.urlsafe_b64decode(token + "=")
    assert len(token) == 43 and len(raw) == 32
    assert url.path == "/invite" and url.query == ""
    assert repo.insert.call_args.kwargs["token_hash"] == hashlib.sha256(raw).digest()
    assert token not in repr(result)
    assert [call[0] for call in repo.mock_calls] == [
        "lock_server",
        "find_actor",
        "insert",
        "commit",
    ]

    repo.commit.side_effect = RuntimeError("commit failed")
    with pytest.raises(RuntimeError, match="commit failed"):
        await service.create(
            invitation.server_id, invitation.created_by_user_id, expires_at=None, max_uses=None
        )


async def test_creation_is_logged_after_commit_with_identifiers_and_no_token(action_lines) -> None:
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = InvitationActor(False, False, True)
    invitation = details()
    repo.insert.return_value = invitation
    service = InvitationService(repo, "https://app.example/invite", clock=lambda: NOW)
    arguments = (invitation.server_id, invitation.created_by_user_id)

    await service.create(*arguments, expires_at=None, max_uses=None)
    repo.commit.side_effect = RuntimeError("commit failed")
    with pytest.raises(RuntimeError, match="commit failed"):
        await service.create(*arguments, expires_at=None, max_uses=None)

    assert action_lines() == [
        {
            "message": "Invitation created",
            "server_id": str(invitation.server_id),
            "invitation_id": str(invitation.id),
            "actor_user_id": str(invitation.created_by_user_id),
        }
    ]


async def test_expiry_is_checked_after_waiting_for_the_server_lock() -> None:
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = InvitationActor(True, False, False)
    current = NOW

    async def delayed_lock(server_id):
        nonlocal current
        current += timedelta(seconds=2)
        return True

    repo.lock_server.side_effect = delayed_lock
    service = InvitationService(repo, "https://app.example/invite", clock=lambda: current)
    with pytest.raises(InvalidInvitationExpiryError):
        await service.create(uuid4(), uuid4(), expires_at=NOW + timedelta(seconds=1), max_uses=1)
    repo.insert.assert_not_awaited()
    repo.commit.assert_not_awaited()


@pytest.mark.parametrize(
    "actor",
    [None, InvitationActor(False, False, False)],
)
async def test_missing_current_authority_prevents_creation(actor) -> None:
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = actor
    service = InvitationService(repo, "https://app.example/invite")
    with pytest.raises(InvitationUnavailableError):
        await service.create(uuid4(), uuid4(), expires_at=None, max_uses=None)
    repo.insert.assert_not_awaited()


async def test_missing_landing_url_disables_only_link_creation() -> None:
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = InvitationActor(True, False, False)
    repo.list_active.return_value = []
    service = InvitationService(repo, None)
    with pytest.raises(InvitationLinksDisabledError):
        await service.create(uuid4(), uuid4(), expires_at=None, max_uses=None)
    repo.insert.assert_not_awaited()
    page = await service.list_active(uuid4(), uuid4(), limit=10, cursor=None)
    assert page.invitations == []


async def test_repeated_revocation_preserves_timestamp_and_backwards_clock_is_safe() -> None:
    repo = AsyncMock()
    repo.lock_server.return_value = True
    repo.find_actor.return_value = InvitationActor(True, False, False)
    invitation = details()
    repo.find_invitation.return_value = invitation
    service = InvitationService(repo, None, clock=lambda: NOW - timedelta(seconds=1))
    await service.revoke(invitation.server_id, uuid4(), invitation.id)
    repo.revoke.assert_awaited_once_with(invitation.id, NOW)
    repo.find_invitation.return_value = replace(invitation, revoked_at=NOW)
    await service.revoke(invitation.server_id, uuid4(), invitation.id)
    assert repo.revoke.await_count == 1
    assert repo.commit.await_count == 2
