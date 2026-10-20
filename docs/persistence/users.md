# Users persistence

[Persistence index](../persistence-design.md) · PostgreSQL / SQLAlchemy / Alembic

Accounts, sessions, recovery, profiles, and global staff state. Community access
and notification delivery remain external contracts.

Authentication/session decisions are recorded in the Users
[authentication decision record](../../../discordia-users/docs/adr/0001-authentication-and-session-identity.md).

## Model

| Table | Purpose and key |
| --- | --- |
| `users` | Account, normalized unique email, optional password hash, status/staff state, security version; PK `id` |
| `profiles` | Display name, avatar URL, bio, optimistic version; PK/FK `user_id` |
| `sessions` | Unique refresh-token hash, expiry and revocation; PK `id`, FK `user_id` |
| `password_reset_tokens` | Unique token hash, expiry and single-use state; PK `id`, FK `user_id` |
| `account_actions` | Administrative actor, target, action and time; unique `(user_id, security_version)` |
| `federated_identities` | Unique Google subject and per-user Google link; internal FK `user_id` |
| `federated_login_attempts` | SHA-256 nonce digest, creation and five-minute expiry; no bearer credential |
| `user_blocks` | Directed private-contact block; composite PK/FKs `blocker_user_id`, `blocked_user_id` |
| `identity_outbox` | Durable security/recovery publication; stable event PK `id` |

```mermaid
erDiagram
    users ||--o| profiles : has
    users ||--o{ sessions : opens
    users ||--o{ federated_identities : links
    users ||--o{ user_blocks : blocks_or_is_blocked
    users ||--o{ password_reset_tokens : requests
    users ||--o{ account_actions : records
    users ||--o{ identity_outbox : produces
```

Exact schema: [models](../../../discordia-users/app/modules/identity/models.py),
[initial migration](../../../discordia-users/alembic/versions/0001_identity_schema.py) and
[Google identity migration](../../../discordia-users/alembic/versions/0002_federated_identity.py).
Run all revisions through `0003_merge_identity_heads`, which also retains the
independent user-block migration already in `dev`.
User references, including nullable audit actors, are internal restrictive FKs.
Exported user/session/reset/event IDs have no cross-service FKs.

## Rules for business implementation

- Registration creates account/profile atomically. Email is trimmed and lowercase,
  including the local part; retain dots and `+` suffixes. Display names need not be unique.
- Accounts are `active` or `suspended`. Security operations lock the account before
  sessions/tokens; suspension cannot race with creation of a valid session.
- Sessions last at most seven days; access JWTs at most fifteen minutes, carrying
  `sub`, `sid`, and security version. Refresh conditionally rotates the hash:
  one concurrent request wins; losing the successful response requires login again.
- Immediate revocation requires checking current session validity for new operations;
  JWT expiry alone is insufficient. Events close invalid open connections.
- Recovery has one outstanding token per account and a maximum one-hour lifetime.
  Issuance revokes its predecessor, even if expired. Consumption, password update,
  session revocation and security-version increment commit together.
- Suspension/staff changes update state/version, revoke sessions, append an action,
  and enqueue publication atomically. Repeated desired state is a no-op; reactivation
  never restores sessions. Logout revokes/enqueues once.
- Account/profile writes explicitly set `updated_at` in the same transaction; its
  database default applies only to insertion. Write-path tests must verify this.
- Profile writes compare/increment `version`. Limits: display name 100 characters,
  bio 500; avatar is an external JPEG/PNG/WebP URL, maximum object size 5 MB.
- Backoffice uses cursor pages of 50, maximum 100, status filters and email/name
  prefix search. Indexes cover those queries, account session/audit history,
  expiry cleanup and due/published/expiring outbox work. No substring search.

## Publication and security

| Event | Required contract |
| --- | --- |
| `users.account_security_changed.v1` | User ID, complete status/staff snapshot, monotonic security version |
| `users.session_revoked.v1` | User/session IDs and revocation time |
| `users.password_recovery_requested.v1` | Reset ID, expiry, protected email/token delivery envelope |

Publish with stable event IDs and broker confirmation. Claim bounded attempts with
`FOR UPDATE SKIP LOCKED`; reschedule transient failures and retain explicit terminal
failures. Confirmation followed by a crash can duplicate delivery. Apply security
versions per account; deduplicate recovery independently by request ID.

Passwords use full Argon2id encoded hashes. Refresh/recovery tokens have 256 random
bits and stored 32-byte SHA-256 hashes. Recovery delivery additionally needs a
short-lived authenticated-encrypted envelope; see [Notifications](notifications.md).
The future recovery write path must validate the event-specific envelope and expiry,
keep plaintext delivery material out of JSON payloads, and test rejection of malformed
requests. The database only enforces paired ciphertext/key fields, not encryption.
Erase its ciphertext/key reference after publication or expiry. Never log tokens,
passwords, ciphertext, emails, private reasons, or credential-bearing URLs.

## Retention and remaining scope

| Data | Retention |
| --- | --- |
| Accounts/profiles | Account lifetime; physical account deletion needs a separate lifecycle decision |
| Sessions/reset tokens | Batch purge seven days after expiry; validity never depends on cleanup |
| Account actions | 180 days; runtime INSERT/SELECT only, maintenance performs cleanup |
| Published outbox | Seven days; pending work is retained, expired recovery loses sensitive material |

Login, Argon2id verification, session creation, current-session validation,
single-winner refresh rotation, logout/outbox enqueue, refresh-token hashing, and
RS256 access-token issuance are implemented. Envelope serialization, publisher and
cleanup workers, gateway enforcement/rate-limit policy, and the avatar provider remain
to implement.
Google proof exchange and its single-use challenge are implemented; first linking
requires the existing local password. See [ADR 0011](../../../discordia-users/docs/adr/0011-google-login-and-account-linking.md).
Staff provisioning is administrative, never public self-assignment. Blocks,
PIN/2FA, public profiles and custom/activity status remain deferred optional features.
