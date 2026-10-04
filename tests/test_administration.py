from contextlib import asynccontextmanager
from datetime import UTC, datetime
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.modules.identity.administration.router import (
    get_account_suspension_repository,
)
from app.modules.identity.administration.service import (
    AdministrativeAccountNotFoundError,
    AdministrativeActor,
    LockedAdministrativeAccount,
    StaffRequiredError,
    suspend_account,
)

NOW = datetime(2026, 10, 4, 12, 0, tzinfo=UTC)
STAFF_ID = UUID("00000000-0000-4000-8000-000000000101")
TARGET_ID = UUID("00000000-0000-4000-8000-000000000102")
SESSION_IDS = [
    UUID("00000000-0000-4000-8000-000000000103"),
    UUID("00000000-0000-4000-8000-000000000104"),
]


class RecordingAccountSuspensionRepository:
    def __init__(
        self,
        *,
        account: LockedAdministrativeAccount | None = None,
        revoked_session_ids: list[UUID] | None = None,
        fail_on: str | None = None,
    ) -> None:
        self.account = account
        self.revoked_session_ids = revoked_session_ids or []
        self.fail_on = fail_on
        self.calls: list[tuple] = []

    @asynccontextmanager
    async def transaction(self):
        self.calls.append(("transaction_started",))
        try:
            yield self
        except Exception:
            self.calls.append(("transaction_rolled_back",))
            raise
        else:
            self.calls.append(("transaction_committed",))

    async def lock_account(self, user_id: UUID):
        self.calls.append(("lock_account", user_id))
        return self.account

    async def mark_suspended(
        self,
        user_id: UUID,
        security_version: int,
        updated_at: datetime,
    ) -> None:
        self.calls.append(("mark_suspended", user_id, security_version, updated_at))

    async def revoke_unrevoked_sessions(
        self,
        *,
        user_id: UUID,
        revoked_at: datetime,
        reason: str,
    ) -> list[UUID]:
        self.calls.append(("revoke_unrevoked_sessions", user_id, revoked_at, reason))
        return self.revoked_session_ids

    def add_account_action(
        self,
        *,
        user_id: UUID,
        actor_user_id: UUID,
        security_version: int,
        created_at: datetime,
    ) -> None:
        self.calls.append(
            (
                "add_account_action",
                user_id,
                actor_user_id,
                security_version,
                created_at,
            )
        )
        if self.fail_on == "audit":
            raise RuntimeError("simulated audit failure")

    def add_session_revocation_event(
        self,
        *,
        user_id: UUID,
        session_id: UUID,
        revoked_at: datetime,
    ) -> None:
        self.calls.append(("add_session_revocation_event", user_id, session_id, revoked_at))
        if self.fail_on == "outbox":
            raise RuntimeError("simulated outbox failure")


def active_target(*, status: str = "active") -> LockedAdministrativeAccount:
    return LockedAdministrativeAccount(
        user_id=TARGET_ID,
        status=status,
        security_version=7,
    )


@pytest.mark.asyncio
async def test_staff_suspends_active_target_in_one_ordered_transaction() -> None:
    repository = RecordingAccountSuspensionRepository(
        account=active_target(),
        revoked_session_ids=SESSION_IDS,
    )

    assert (
        await suspend_account(
            actor=AdministrativeActor(user_id=STAFF_ID, is_staff=True),
            target_user_id=TARGET_ID,
            repository=repository,
            clock=lambda: NOW,
        )
        is None
    )

    assert repository.calls == [
        ("transaction_started",),
        ("lock_account", TARGET_ID),
        ("mark_suspended", TARGET_ID, 8, NOW),
        ("revoke_unrevoked_sessions", TARGET_ID, NOW, "suspension"),
        ("add_account_action", TARGET_ID, STAFF_ID, 8, NOW),
        ("add_session_revocation_event", TARGET_ID, SESSION_IDS[0], NOW),
        ("add_session_revocation_event", TARGET_ID, SESSION_IDS[1], NOW),
        ("transaction_committed",),
    ]


@pytest.mark.asyncio
async def test_non_staff_is_rejected_before_target_discovery() -> None:
    repository = RecordingAccountSuspensionRepository(account=active_target())

    with pytest.raises(StaffRequiredError):
        await suspend_account(
            actor=AdministrativeActor(user_id=STAFF_ID, is_staff=False),
            target_user_id=TARGET_ID,
            repository=repository,
            clock=lambda: NOW,
        )

    assert repository.calls == []


@pytest.mark.asyncio
async def test_missing_target_is_reported_only_after_staff_authorization() -> None:
    repository = RecordingAccountSuspensionRepository(account=None)

    with pytest.raises(AdministrativeAccountNotFoundError):
        await suspend_account(
            actor=AdministrativeActor(user_id=STAFF_ID, is_staff=True),
            target_user_id=TARGET_ID,
            repository=repository,
            clock=lambda: NOW,
        )

    assert repository.calls == [
        ("transaction_started",),
        ("lock_account", TARGET_ID),
        ("transaction_rolled_back",),
    ]


@pytest.mark.asyncio
async def test_already_suspended_target_is_an_idempotent_no_op() -> None:
    repository = RecordingAccountSuspensionRepository(
        account=active_target(status="suspended"),
        revoked_session_ids=SESSION_IDS,
    )

    await suspend_account(
        actor=AdministrativeActor(user_id=STAFF_ID, is_staff=True),
        target_user_id=TARGET_ID,
        repository=repository,
        clock=lambda: NOW,
    )

    assert repository.calls == [
        ("transaction_started",),
        ("lock_account", TARGET_ID),
        ("transaction_committed",),
    ]


@pytest.mark.asyncio
async def test_only_newly_revoked_sessions_receive_events() -> None:
    repository = RecordingAccountSuspensionRepository(
        account=active_target(),
        revoked_session_ids=[SESSION_IDS[1]],
    )

    await suspend_account(
        actor=AdministrativeActor(user_id=STAFF_ID, is_staff=True),
        target_user_id=TARGET_ID,
        repository=repository,
        clock=lambda: NOW,
    )

    event_calls = [call for call in repository.calls if call[0] == "add_session_revocation_event"]
    assert event_calls == [("add_session_revocation_event", TARGET_ID, SESSION_IDS[1], NOW)]


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_point", ["audit", "outbox"])
async def test_intermediate_failure_is_not_reported_as_success(
    failure_point: str,
) -> None:
    repository = RecordingAccountSuspensionRepository(
        account=active_target(),
        revoked_session_ids=SESSION_IDS,
        fail_on=failure_point,
    )

    with pytest.raises(RuntimeError, match=f"simulated {failure_point} failure"):
        await suspend_account(
            actor=AdministrativeActor(user_id=STAFF_ID, is_staff=True),
            target_user_id=TARGET_ID,
            repository=repository,
            clock=lambda: NOW,
        )

    assert repository.calls[-1] == ("transaction_rolled_back",)


def administration_client(
    settings: Settings,
    repository: RecordingAccountSuspensionRepository,
) -> TestClient:
    application = create_app(settings)
    application.dependency_overrides[get_account_suspension_repository] = lambda: repository
    return TestClient(application)


def staff_headers() -> dict[str, str]:
    return {
        "X-Discordia-User-Id": str(STAFF_ID),
        "X-Discordia-Is-Staff": "true",
    }


def test_http_success_is_empty_idempotent_and_non_cacheable(
    settings: Settings,
) -> None:
    repository = RecordingAccountSuspensionRepository(account=active_target())
    url = f"/api/v1/users/admin/{TARGET_ID}/suspensions"

    with administration_client(settings, repository) as client:
        first = client.post(url, headers=staff_headers())
        repository.account = active_target(status="suspended")
        repeated = client.post(url, headers=staff_headers())

    for response in (first, repeated):
        assert response.status_code == 204
        assert response.content == b""
        assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"X-Discordia-User-Id": str(STAFF_ID)},
        {"X-Discordia-Is-Staff": "true"},
        {
            "X-Discordia-User-Id": str(STAFF_ID),
            "X-Discordia-Is-Staff": "True",
        },
        {
            "X-Discordia-User-Id": str(STAFF_ID),
            "X-Discordia-Is-Staff": "1",
        },
    ],
    ids=[
        "both-missing",
        "staff-flag-missing",
        "user-id-missing",
        "noncanonical-case",
        "noncanonical-boolean",
    ],
)
def test_missing_or_noncanonical_actor_identity_is_unauthorized(
    settings: Settings,
    headers: dict[str, str],
) -> None:
    repository = RecordingAccountSuspensionRepository(account=active_target())

    with administration_client(settings, repository) as client:
        response = client.post(
            f"/api/v1/users/admin/{TARGET_ID}/suspensions",
            headers=headers,
        )

    assert response.status_code == 401
    assert response.json() == {"detail": "Authentication required."}
    assert response.headers["cache-control"] == "no-store"
    assert repository.calls == []


@pytest.mark.parametrize(
    "duplicated_header",
    ["X-Discordia-User-Id", "X-Discordia-Is-Staff"],
)
def test_duplicate_actor_headers_are_unauthorized(
    settings: Settings,
    duplicated_header: str,
) -> None:
    headers = list(staff_headers().items())
    duplicate_value = str(STAFF_ID) if duplicated_header.endswith("User-Id") else "true"
    headers.append((duplicated_header, duplicate_value))
    repository = RecordingAccountSuspensionRepository(account=active_target())

    with administration_client(settings, repository) as client:
        response = client.post(
            f"/api/v1/users/admin/{TARGET_ID}/suspensions",
            headers=headers,
        )

    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    assert repository.calls == []


def test_authenticated_non_staff_receives_safe_forbidden_response(
    settings: Settings,
) -> None:
    repository = RecordingAccountSuspensionRepository(account=active_target())
    headers = staff_headers() | {"X-Discordia-Is-Staff": "false"}

    with administration_client(settings, repository) as client:
        response = client.post(
            f"/api/v1/users/admin/{TARGET_ID}/suspensions",
            headers=headers,
        )

    assert response.status_code == 403
    assert response.json() == {
        "code": "staff_required",
        "message": "Staff access is required.",
    }
    assert response.headers["cache-control"] == "no-store"
    assert repository.calls == []


def test_unknown_target_and_invalid_target_id_have_safe_errors(
    settings: Settings,
) -> None:
    repository = RecordingAccountSuspensionRepository(account=None)

    with administration_client(settings, repository) as client:
        missing = client.post(
            f"/api/v1/users/admin/{TARGET_ID}/suspensions",
            headers=staff_headers(),
        )
        malformed = client.post(
            "/api/v1/users/admin/not-a-uuid/suspensions",
            headers=staff_headers(),
        )

    assert missing.status_code == 404
    assert missing.json() == {
        "code": "account_not_found",
        "message": "Account not found.",
    }
    assert missing.headers["cache-control"] == "no-store"
    assert malformed.status_code == 422
    assert malformed.json() == {
        "code": "invalid_request",
        "message": "Request body is invalid.",
    }
    assert malformed.headers["cache-control"] == "no-store"
