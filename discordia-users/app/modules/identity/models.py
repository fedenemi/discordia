"""Describe the Users service's identity and login-session database tables.

``User`` stores account identity and the password hash used during login. ``Session``
represents one refreshable login on a browser or native client and stores only a
hash of its refresh token. Device PIN and two-factor tables retain protected verifier
material, digest-only bearers, and bounded attempt state. The constraints preserve
invariants even when data is written outside the normal application path. These tables
are private to Users; other services receive identity through APIs or signed tokens.
"""

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
    literal_column,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class User(Base):
    """Own global account credentials, status, and stale-identity invalidation.

    ``security_version`` is copied into access tokens and compared on every current
    session validation. Advancing it invalidates all older access-token identity at
    once, while explicit session revocation independently blocks refresh credentials.
    Community membership and permissions do not belong to this table or service.

    ``password_failed_attempts`` and ``password_locked_until`` hold the per-account
    password-login lockout. They live on this row because the login transaction
    already locks it, so concurrent guesses are counted one at a time. The checks
    keep the pair consistent even for writes made outside the application: the
    counter never exceeds the limit and a lock exists only at that limit.
    """

    __tablename__ = "users"
    __table_args__ = (
        UniqueConstraint("email", name="uq_users_email"),
        CheckConstraint(
            "email = lower(btrim(email)) AND length(email) > 0", name="email_normalized"
        ),
        CheckConstraint("length(btrim(password_hash)) > 0", name="password_hash_nonempty"),
        CheckConstraint("status IN ('active', 'suspended')", name="status"),
        CheckConstraint("security_version > 0", name="security_version"),
        CheckConstraint(
            "password_failed_attempts >= 0 AND password_failed_attempts <= 5",
            name="password_failed_attempts",
        ),
        CheckConstraint(
            "password_locked_until IS NULL OR password_failed_attempts = 5",
            name="password_lock_requires_limit",
        ),
        Index("ix_users_created_at_id", "created_at", "id"),
        Index("ix_users_status_created_at_id", "status", "created_at", "id"),
        Index("ix_users_email_prefix", "email", postgresql_ops={"email": "text_pattern_ops"}),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    email: Mapped[str] = mapped_column(String(254))
    password_hash: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), server_default="active")
    is_staff: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    security_version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    password_failed_attempts: Mapped[int] = mapped_column(Integer, server_default="0")
    password_locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class UserBlock(Base):
    """Persist one directed decision by a user to reject private contact.

    ``blocker_user_id`` owns the decision. ``blocked_user_id`` is the account that
    may no longer initiate private contact with that owner. The composite key makes
    repeated and concurrent block requests converge on the same durable relation.
    """

    __tablename__ = "user_blocks"
    __table_args__ = (
        CheckConstraint("blocker_user_id <> blocked_user_id", name="distinct_users"),
        Index(
            "ix_user_blocks_blocker_created_at_blocked",
            "blocker_user_id",
            text("created_at DESC"),
            text("blocked_user_id DESC"),
        ),
    )

    blocker_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), primary_key=True
    )
    blocked_user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), primary_key=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Profile(Base):
    """Keep profile text and a write counter; repository row locks serialize edits.

    Empty custom status means absent, independent of transient availability.
    A database default keeps pre-status writers compatible during rollout.
    """

    __tablename__ = "profiles"
    __table_args__ = (
        CheckConstraint("length(btrim(display_name)) > 0", name="display_name_nonempty"),
        CheckConstraint("version > 0", name="version"),
        CheckConstraint(
            "activity_preference IN ('automatic', 'do_not_disturb', 'invisible')",
            name="activity_preference",
        ),
        CheckConstraint("activity_preference_version > 0", name="activity_preference_version"),
        Index(
            "ix_profiles_display_name_prefix",
            literal_column("lower(display_name)").label("display_name_lower"),
            postgresql_ops={"display_name_lower": "text_pattern_ops"},
        ),
    )

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), primary_key=True
    )
    display_name: Mapped[str] = mapped_column(String(100))
    avatar_url: Mapped[str | None] = mapped_column(Text)
    bio: Mapped[str] = mapped_column(String(500), server_default="")
    custom_status: Mapped[str] = mapped_column(String(64), server_default="")
    activity_preference: Mapped[str] = mapped_column(String(16), server_default="automatic")
    activity_preference_version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    version: Mapped[int] = mapped_column(BigInteger, server_default="1")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class Session(Base):
    """Make one login independently revocable without storing its bearer credential.

    The row retains only a 32-byte SHA-256 refresh lookup key and an absolute expiry of
    at most seven days. Refresh replaces that key but never slides the deadline; logout,
    suspension, password reset, and staff changes can record why the session ended.
    Access-token validity still also depends on the owning account's security version.
    """

    __tablename__ = "sessions"
    __table_args__ = (
        UniqueConstraint("refresh_token_hash", name="uq_sessions_refresh_token_hash"),
        CheckConstraint("octet_length(refresh_token_hash) = 32", name="hash_length"),
        CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '7 days'",
            name="expiry",
        ),
        CheckConstraint(
            "(revoked_at IS NULL) = (revocation_reason IS NULL)", name="revocation_pair"
        ),
        CheckConstraint(
            "revocation_reason IN ('logout', 'suspension', 'password_reset', 'staff_change')",
            name="revocation_reason",
        ),
        Index("ix_sessions_user_created_at_id", "user_id", "created_at", "id"),
        Index("ix_sessions_created_at_user", "created_at", "user_id"),
        Index("ix_sessions_expires_at_id", "expires_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    refresh_token_hash: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    refreshed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revocation_reason: Mapped[str | None] = mapped_column(String(32))


class FederatedIdentity(Base):
    """Link Google's stable subject to one Users-owned account.

    Email is used only for the initial ownership decision, never as the lasting
    provider identifier. Unique constraints protect simultaneous first logins and
    prevent silently replacing an account's previously linked Google identity.
    """

    __tablename__ = "federated_identities"
    __table_args__ = (
        UniqueConstraint("provider", "subject", name="uq_federated_identity_subject"),
        UniqueConstraint("user_id", "provider", name="uq_federated_identity_user"),
        CheckConstraint("provider = 'google'", name="provider"),
        CheckConstraint("length(subject) > 0", name="subject_nonempty"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    provider: Mapped[str] = mapped_column(String(16))
    subject: Mapped[str] = mapped_column(String(255))


class FederatedLoginAttempt(Base):
    """Retain a short-lived nonce until one successful session consumes it.

    The client keeps the random challenge in memory; only its SHA-256 hex digest
    is persisted and sent to Google as the nonce. A proof therefore cannot redeem
    itself without the original challenge. Consumption shares the account/session
    transaction, so rollback leaves the attempt available until its fixed expiry.
    """

    __tablename__ = "federated_login_attempts"
    __table_args__ = (
        CheckConstraint("length(nonce) = 64", name="nonce_length"),
        CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '5 minutes'",
            name="expiry",
        ),
        Index("ix_federated_login_attempts_expiry", "expires_at"),
    )

    nonce: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class DevicePinCredential(Base):
    """Protect PIN access with a high-entropy installation credential and lock state.

    The lookup hash cannot authenticate by itself, while ``pin_hash`` is Argon2id over
    both the unpersisted device secret and numeric PIN. The enrolled security version
    invalidates this credential after account-wide security changes. Failure state is
    device-specific so one installation cannot lock every other enrolled device.
    """

    __tablename__ = "device_pin_credentials"
    __table_args__ = (
        UniqueConstraint("credential_hash", name="uq_device_pin_credentials_hash"),
        CheckConstraint("octet_length(credential_hash) = 32", name="hash_length"),
        CheckConstraint("length(btrim(pin_hash)) > 0", name="pin_hash_nonempty"),
        CheckConstraint("enrolled_security_version > 0", name="security_version"),
        CheckConstraint("failed_attempts >= 0 AND failed_attempts <= 5", name="failed_attempts"),
        CheckConstraint("locked_until IS NULL OR failed_attempts = 5", name="lock_requires_limit"),
        Index(
            "ix_device_pin_credentials_user_created_at_id",
            "user_id",
            "created_at",
            "id",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    credential_hash: Mapped[bytes] = mapped_column(LargeBinary)
    pin_hash: Mapped[str] = mapped_column(Text)
    enrolled_security_version: Mapped[int] = mapped_column(BigInteger)
    failed_attempts: Mapped[int] = mapped_column(Integer, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TwoFactorConfiguration(Base):
    """Store one encrypted TOTP seed and replay boundary for an account.

    Pending enrollment never affects login. Activation requires a verified code and
    changes the state atomically with creation of recovery-code digests. The latest
    accepted TOTP counter prevents the same short-lived code from authenticating two
    concurrent operations.
    """

    __tablename__ = "two_factor_configurations"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'active')", name="status"),
        CheckConstraint(
            "octet_length(totp_secret_ciphertext) >= 29", name="ciphertext_minimum_length"
        ),
        CheckConstraint("length(btrim(encryption_key_id)) > 0", name="key_id_nonempty"),
        CheckConstraint(
            "(status = 'pending' AND pending_expires_at IS NOT NULL "
            "AND confirmed_at IS NULL AND last_totp_counter IS NULL) OR "
            "(status = 'active' AND pending_expires_at IS NULL "
            "AND confirmed_at IS NOT NULL AND last_totp_counter IS NOT NULL)",
            name="lifecycle",
        ),
    )

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="RESTRICT"), primary_key=True
    )
    totp_secret_ciphertext: Mapped[bytes] = mapped_column(LargeBinary)
    encryption_key_id: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(16))
    pending_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    confirmed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_totp_counter: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TwoFactorRecoveryCode(Base):
    """Persist only one irreversible digest for each single-use recovery code."""

    __tablename__ = "two_factor_recovery_codes"
    __table_args__ = (
        UniqueConstraint("user_id", "code_hash", name="uq_two_factor_recovery_code_hash"),
        CheckConstraint("octet_length(code_hash) = 32", name="hash_length"),
        Index(
            "ix_two_factor_recovery_codes_user_consumed_id",
            "user_id",
            "consumed_at",
            "id",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    code_hash: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class TwoFactorChallenge(Base):
    """Retain a digest-only first-factor proof until one bounded verification wins."""

    __tablename__ = "two_factor_challenges"
    __table_args__ = (
        UniqueConstraint("challenge_hash", name="uq_two_factor_challenges_hash"),
        CheckConstraint("octet_length(challenge_hash) = 32", name="hash_length"),
        CheckConstraint("authenticated_security_version > 0", name="security_version"),
        CheckConstraint(
            "refresh_token_delivery IN ('cookie', 'body')", name="refresh_token_delivery"
        ),
        CheckConstraint("failed_attempts >= 0 AND failed_attempts <= 5", name="failed_attempts"),
        CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '5 minutes'",
            name="expiry",
        ),
        Index("ix_two_factor_challenges_user_created_at_id", "user_id", "created_at", "id"),
        Index("ix_two_factor_challenges_expires_at_id", "expires_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    challenge_hash: Mapped[bytes] = mapped_column(LargeBinary)
    authenticated_security_version: Mapped[int] = mapped_column(BigInteger)
    refresh_token_delivery: Mapped[str] = mapped_column(String(8))
    failed_attempts: Mapped[int] = mapped_column(Integer, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PasswordResetToken(Base):
    """Allow one short-lived recovery attempt without storing its bearer token."""

    __tablename__ = "password_reset_tokens"
    __table_args__ = (
        UniqueConstraint("token_hash", name="uq_password_reset_tokens_token_hash"),
        CheckConstraint("octet_length(token_hash) = 32", name="hash_length"),
        CheckConstraint(
            "expires_at > created_at AND expires_at <= created_at + interval '1 hour'",
            name="expiry",
        ),
        CheckConstraint("consumed_at IS NULL OR revoked_at IS NULL", name="terminal_state"),
        Index(
            "uq_password_reset_tokens_outstanding_user",
            "user_id",
            unique=True,
            postgresql_where=text("consumed_at IS NULL AND revoked_at IS NULL"),
        ),
        Index("ix_password_reset_tokens_user_created_at_id", "user_id", "created_at", "id"),
        Index("ix_password_reset_tokens_expires_at_id", "expires_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    token_hash: Mapped[bytes] = mapped_column(LargeBinary)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now() + interval '1 hour'")
    )
    consumed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class AccountAction(Base):
    """Audit versioned security transitions without runtime history rewrites."""

    __tablename__ = "account_actions"
    __table_args__ = (
        UniqueConstraint(
            "user_id", "security_version", name="uq_account_actions_user_security_version"
        ),
        CheckConstraint("origin IN ('staff', 'bootstrap')", name="origin"),
        CheckConstraint("origin <> 'staff' OR actor_user_id IS NOT NULL", name="staff_actor"),
        CheckConstraint(
            "action IN ('suspended', 'reactivated', 'staff_granted', 'staff_revoked')",
            name="action",
        ),
        CheckConstraint("security_version > 0", name="security_version"),
        Index("ix_account_actions_user_created_at_id", "user_id", "created_at", "id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    actor_user_id: Mapped[UUID | None] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    origin: Mapped[str] = mapped_column(String(16))
    action: Mapped[str] = mapped_column(String(32))
    security_version: Mapped[int] = mapped_column(BigInteger)
    reason: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class IdentityOutbox(Base):
    """Commit identity delivery intent atomically with the state that requires it.

    Logout and password reset use the outbox so a crash after database commit cannot
    silently lose the revocation fact. Recovery additionally stores ciphertext and a
    key reference because Notifications must later recover the recipient and reset
    bearer; terminal publication, expiry, or invalidity erases those protected bytes.
    Outbox state supports at-least-once processing and does not promise exactly once.
    """

    __tablename__ = "identity_outbox"
    __table_args__ = (
        CheckConstraint("jsonb_typeof(payload) = 'object'", name="payload_object"),
        CheckConstraint("attempt_count >= 0", name="attempt_count"),
        CheckConstraint(
            "(encrypted_payload IS NULL) = (encryption_key_id IS NULL)", name="encryption_pair"
        ),
        CheckConstraint("published_at IS NULL OR failed_at IS NULL", name="terminal_state"),
        CheckConstraint(
            "event_type IN ('users.account_security_changed.v1', "
            "'users.session_revoked.v1', 'users.password_recovery_requested.v1', "
            "'users.activity_preference_changed.v1', 'users.live_dispatch.v1')",
            name="event_type",
        ),
        Index(
            "ix_identity_outbox_pending",
            "available_at",
            "id",
            postgresql_where=text("published_at IS NULL AND failed_at IS NULL"),
        ),
        Index(
            "ix_identity_outbox_published",
            "published_at",
            "id",
            postgresql_where=text("published_at IS NOT NULL"),
        ),
        Index(
            "ix_identity_outbox_expires",
            "expires_at",
            "id",
            postgresql_where=text("expires_at IS NOT NULL"),
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    event_type: Mapped[str] = mapped_column(String(64))
    payload: Mapped[dict[str, object]] = mapped_column(JSONB)
    encrypted_payload: Mapped[bytes | None] = mapped_column(LargeBinary)
    encryption_key_id: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    failed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    attempt_count: Mapped[int] = mapped_column(Integer, server_default="0")
    last_error_code: Mapped[str | None] = mapped_column(String(64))
