"""Prove that identity log lines carry identifiers and outcomes, never submitted secrets."""

import ast
import json
import logging
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.factory import create_app
from app.core.logs import JsonLogFormatter
from app.modules.identity.recovery.reset import (
    InvalidRecoveryLinkError,
    LockedResetToken,
    PasswordResetCommand,
    PasswordResetService,
)
from app.modules.identity.recovery.router import get_recovery_service
from app.modules.identity.recovery.service import (
    ProtectedRecoveryEnvelope,
    RecoveryAccount,
    RecoveryCredential,
    RecoveryRequestService,
)
from app.modules.identity.sessions.login import (
    EstablishedSession,
    InvalidCredentialsError,
    PendingTwoFactorChallenge,
)
from app.modules.identity.sessions.router import get_login_service

NOW = datetime(2026, 12, 4, 12, 0, tzinfo=UTC)
USER_ID = UUID("00000000-0000-4000-8000-000000000001")
SESSION_ID = UUID("00000000-0000-4000-8000-000000000002")
RESET_ID = UUID("00000000-0000-4000-8000-000000000003")
SUBMITTED_EMAIL = "Private.Person@Example.com"
SUBMITTED_PASSWORD = "Sup3r-Private-Passphrase"
ACCESS_TOKEN = "signed-access-token-value"
REFRESH_TOKEN = "opaque-refresh-token-value"
CHALLENGE = "opaque-first-factor-proof"
RECOVERY_TOKEN = "r" * 43

LOG_METHODS = {"debug", "info", "warning", "error", "exception", "critical", "log"}
FORBIDDEN_WORDS = {
    "authorization",
    "body",
    "challenge",
    "ciphertext",
    "code",
    "codes",
    "cookie",
    "credential",
    "email",
    "name",
    "nonce",
    "password",
    "pin",
    "proof",
    "secret",
    "subject",
    "token",
}
# The Google error handler logs its public failure code, held in a variable named ``code``.
REVIEWED_IDENTIFIERS = {("app/modules/identity/federation/router.py", "code")}


def rendered(caplog: pytest.LogCaptureFixture) -> list[dict]:
    """Return every captured record as the JSON object the process would write."""
    return [json.loads(JsonLogFormatter().format(record)) for record in caplog.records]


def assert_absent(entries: list[dict], *secrets: str) -> None:
    text = json.dumps(entries).lower()
    for secret in secrets:
        assert secret.lower() not in text


def line(entries: list[dict], message: str) -> dict:
    matches = [entry for entry in entries if entry["message"] == message]
    assert len(matches) == 1, f"expected one {message!r} line"
    return matches[0]


class StubLoginService:
    def __init__(self, outcome) -> None:
        self._outcome = outcome

    async def establish(self, _command):
        if isinstance(self._outcome, Exception):
            raise self._outcome
        return self._outcome


ESTABLISHED = EstablishedSession(
    access_token=ACCESS_TOKEN,
    access_token_expires_at=NOW + timedelta(minutes=15),
    refresh_token=REFRESH_TOKEN,
    session_id=SESSION_ID,
    session_expires_at=NOW + timedelta(days=7),
    user_id=USER_ID,
    is_staff=False,
)


LOGIN_OUTCOMES = [
    (
        ESTABLISHED,
        201,
        "Password login succeeded",
        {"user_id": str(USER_ID), "session_id": str(SESSION_ID)},
    ),
    (InvalidCredentialsError(), 401, "Password login rejected", {}),
    (
        PendingTwoFactorChallenge(challenge=CHALLENGE, expires_at=NOW + timedelta(minutes=5)),
        202,
        "Password login accepted; second factor required",
        {},
    ),
]


@pytest.mark.parametrize(("outcome", "status_code", "message", "fields"), LOGIN_OUTCOMES)
def test_login_log_lines_never_contain_the_submitted_email_or_password(
    settings: Settings,
    caplog: pytest.LogCaptureFixture,
    outcome,
    status_code: int,
    message: str,
    fields: dict,
) -> None:
    application = create_app(settings)
    application.dependency_overrides[get_login_service] = lambda: StubLoginService(outcome)
    caplog.set_level(logging.DEBUG)

    with TestClient(application) as client:
        response = client.post(
            "/api/v1/users/sessions",
            json={
                "email": SUBMITTED_EMAIL,
                "password": SUBMITTED_PASSWORD,
                "refresh_token_delivery": "body",
            },
        )

    assert response.status_code == status_code
    entries = rendered(caplog)
    outcome_line = line(entries, message)
    assert outcome_line["level"] == "INFO"
    assert {name: outcome_line.get(name) for name in ("user_id", "session_id")} == {
        "user_id": None,
        "session_id": None,
        **fields,
    }
    assert_absent(entries, SUBMITTED_EMAIL, SUBMITTED_PASSWORD)
    assert_absent(entries, ACCESS_TOKEN, REFRESH_TOKEN, CHALLENGE)


class RecoveryTransaction:
    def __init__(self, account: RecoveryAccount | None, latest_request_at) -> None:
        self._account = account
        self._latest_request_at = latest_request_at
        self.added = []

    async def lock_account(self, _email):
        return self._account

    async def latest_request_at(self, _user_id):
        return self._latest_request_at

    async def revoke_outstanding(self, _user_id, _revoked_at) -> None:
        return None

    def add(self, recovery_request) -> None:
        self.added.append(recovery_request)


class RecoveryUnitOfWork:
    def __init__(self, transaction: RecoveryTransaction) -> None:
        self._transaction = transaction

    @asynccontextmanager
    async def transaction(self):
        yield self._transaction


class RecoveryIssuer:
    def issue(self) -> RecoveryCredential:
        return RecoveryCredential(client_value=RECOVERY_TOKEN, lookup_key=b"h" * 32)


class RecoverySealer:
    def seal(self, _command) -> ProtectedRecoveryEnvelope:
        return ProtectedRecoveryEnvelope(
            version=1, key_id="recovery-key-v1", nonce="n" * 16, ciphertext=b"protected"
        )


def request_recovery(settings: Settings, transaction: RecoveryTransaction) -> int:
    service = RecoveryRequestService(
        unit_of_work=RecoveryUnitOfWork(transaction),
        credential_issuer=RecoveryIssuer(),
        envelope_sealer=RecoverySealer(),
        clock=lambda: NOW,
    )
    application = create_app(settings)
    application.dependency_overrides[get_recovery_service] = lambda: service
    with TestClient(application) as client:
        response = client.post(
            "/api/v1/users/password-recovery-requests", json={"email": SUBMITTED_EMAIL}
        )
    return response.status_code


def test_accepted_recovery_is_logged_by_identifiers_without_email_or_token(
    settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    account = RecoveryAccount(USER_ID, SUBMITTED_EMAIL.lower(), "active")
    transaction = RecoveryTransaction(account, None)
    caplog.set_level(logging.DEBUG)

    assert request_recovery(settings, transaction) == 202

    entries = rendered(caplog)
    accepted = line(entries, "Password recovery requested")
    staged = transaction.added[0]
    assert accepted["user_id"] == str(USER_ID)
    assert accepted["reset_id"] == str(staged.reset_id)
    assert accepted["event_id"] == str(staged.event_id)
    assert_absent(entries, SUBMITTED_EMAIL, RECOVERY_TOKEN)


@pytest.mark.parametrize(
    ("account", "latest_request_at", "expected"),
    [
        (None, None, {"reason": "no_active_account"}),
        (
            RecoveryAccount(USER_ID, SUBMITTED_EMAIL.lower(), "suspended"),
            None,
            {"reason": "no_active_account"},
        ),
        (
            RecoveryAccount(USER_ID, SUBMITTED_EMAIL.lower(), "active"),
            NOW - timedelta(seconds=30),
            {"reason": "throttled", "user_id": str(USER_ID)},
        ),
    ],
)
def test_ignored_recovery_is_logged_without_email_and_without_guessing_an_account(
    settings: Settings,
    caplog: pytest.LogCaptureFixture,
    account: RecoveryAccount | None,
    latest_request_at,
    expected: dict,
) -> None:
    caplog.set_level(logging.DEBUG)

    assert request_recovery(settings, RecoveryTransaction(account, latest_request_at)) == 202

    entries = rendered(caplog)
    ignored = line(entries, "Password recovery request ignored")
    assert {name: ignored.get(name) for name in ("reason", "user_id")} == {
        "user_id": None,
        **expected,
    }
    assert_absent(entries, SUBMITTED_EMAIL)


class ResetTransaction:
    def __init__(self, token: LockedResetToken, account_id: UUID | None) -> None:
        self._token = token
        self._account_id = account_id

    async def find_account_id(self, **_query):
        return self._account_id

    async def lock_account(self, _user_id) -> bool:
        return True

    async def lock_token(self, **_query):
        return self._token

    async def mark_token_consumed(self, *_arguments) -> None:
        return None

    async def update_password(self, *_arguments) -> None:
        return None

    async def increment_security_version(self, _user_id) -> None:
        return None

    async def revoke_unrevoked_sessions(self, **_command):
        return []

    def add_session_revocation_event(self, **_command) -> None:
        return None


class ResetUnitOfWork:
    def __init__(self, transaction: ResetTransaction) -> None:
        self._transaction = transaction

    @asynccontextmanager
    async def transaction(self):
        yield self._transaction


class LookupKeyDeriver:
    def derive(self, _token):
        return b"t" * 32


class PasswordHasher:
    async def hash(self, _password) -> str:
        return "encoded-new-password"


def reset_service(*, expires_at: datetime, account_id: UUID | None = USER_ID):
    token = LockedResetToken(
        lookup_key=b"t" * 32, expires_at=expires_at, consumed_at=None, revoked_at=None
    )
    return PasswordResetService(
        unit_of_work=ResetUnitOfWork(ResetTransaction(token, account_id)),
        token_lookup_key_deriver=LookupKeyDeriver(),
        password_hasher=PasswordHasher(),
        clock=lambda: NOW,
    )


RESET_COMMAND = PasswordResetCommand(
    reset_id=str(RESET_ID),
    token=RECOVERY_TOKEN,
    new_password=SUBMITTED_PASSWORD,
    new_password_confirmation=SUBMITTED_PASSWORD,
)


@pytest.mark.asyncio
async def test_completed_reset_is_logged_without_the_link_or_the_new_password(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)

    await reset_service(expires_at=NOW + timedelta(minutes=1)).reset(RESET_COMMAND)

    entries = rendered(caplog)
    completed = line(entries, "Password reset completed")
    assert completed["user_id"] == str(USER_ID)
    assert completed["reset_id"] == str(RESET_ID)
    assert_absent(entries, RECOVERY_TOKEN, SUBMITTED_PASSWORD, "encoded-new-password")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("account_id", "reason"), [(None, "unknown_link"), (USER_ID, "unusable_link")]
)
async def test_rejected_reset_is_logged_by_reason_without_the_link_or_the_new_password(
    caplog: pytest.LogCaptureFixture, account_id: UUID | None, reason: str
) -> None:
    caplog.set_level(logging.DEBUG)
    expired = reset_service(expires_at=NOW - timedelta(seconds=1), account_id=account_id)

    with pytest.raises(InvalidRecoveryLinkError):
        await expired.reset(RESET_COMMAND)

    entries = rendered(caplog)
    assert line(entries, "Password reset rejected")["reason"] == reason
    assert_absent(entries, RECOVERY_TOKEN, SUBMITTED_PASSWORD)


def logged_identifiers(call: ast.Call) -> set[str]:
    """Collect every value name and ``extra`` key a log call passes on.

    For ``challenge.user_id`` the logged value is ``user_id``; the object it is read
    from is not logged, so only the last name of an attribute chain counts.
    """
    found: set[str] = set()
    for argument in [*call.args, *(keyword.value for keyword in call.keywords)]:
        owners = {id(node.value) for node in ast.walk(argument) if isinstance(node, ast.Attribute)}
        for node in ast.walk(argument):
            if id(node) in owners:
                continue
            if isinstance(node, ast.Name):
                found.add(node.id)
            elif isinstance(node, ast.Attribute):
                found.add(node.attr)
            elif isinstance(node, ast.Dict):
                found.update(
                    key.value
                    for key in node.keys
                    if isinstance(key, ast.Constant) and isinstance(key.value, str)
                )
    return found


def test_no_log_call_in_the_service_passes_a_secret_or_personal_value() -> None:
    """Review every log call statically, including branches no test reaches.

    A log call may pass only identifiers and outcomes. Any variable, attribute or
    ``extra`` key whose name contains a word such as ``email``, ``password``,
    ``token`` or ``code`` fails here and must be removed or explicitly reviewed.
    """
    root = Path(__file__).parents[1]
    calls = 0
    violations: list[str] = []
    for path in sorted((root / "app").rglob("*.py")):
        relative = path.relative_to(root).as_posix()
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr in LOG_METHODS
                and isinstance(node.func.value, ast.Name)
                and node.func.value.id in {"logger", "logging"}
            ):
                continue
            calls += 1
            for identifier in sorted(logged_identifiers(node)):
                if identifier.startswith("__"):
                    continue  # ``type(error).__name__`` names a class, not a person.
                words = set(identifier.lower().strip("_").split("_"))
                if words & FORBIDDEN_WORDS and (relative, identifier) not in REVIEWED_IDENTIFIERS:
                    violations.append(f"{relative}:{node.lineno} logs {identifier}")

    assert calls >= 40, "the scan no longer finds the service's log calls"
    assert violations == []
