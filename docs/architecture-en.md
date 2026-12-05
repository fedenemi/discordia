> English translation of [`architecture.md`](architecture.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Users architecture

Users owns Discordia identity: accounts, authentication, sessions, recovery,
global staff state, user profiles, and directed user blocks. Profiles and block
decisions share this identity boundary.

Users does not own community membership, channel permissions, message history,
realtime connections, or notification delivery. Other services consume explicit
Users contracts and never query its database directly.

## Application boundaries

`app/modules/identity` is the bounded-context root, not a flat feature bucket. Its
capability packages are:

- `accounts`: registration policy, transport, schemas, and atomic account/profile/
  initial-session persistence;
- `sessions`: login, validation, refresh, logout, session transport, credential
  delivery, and account/session locking persistence; and
- `pin`: device credential enrollment, numeric PIN verification, per-installation
  lockout, and standard native-session establishment;
- `two_factor`: encrypted TOTP enrollment, password-login challenges, one-time
  recovery codes, and atomic standard-session establishment;
- `recovery`: request acceptance, protected-delivery preparation, transport, schemas,
  and reset/outbox persistence; and
- `administration`: staff-authorized global account-state transitions, starting with
  account suspension, its audit history, and the associated session-revocation intent;
  and
- `blocks`: caller-owned block policy, public transport, bounded reads, persistence,
  and the private contact-decision contract consumed by Communications.

`identity/models.py` remains the shared relational map imported by Alembic and the
capability repositories. `identity/security.py` contains concrete password, refresh,
and access-token adapters reused when registration and login establish sessions. New
business behavior belongs in a capability package rather than another prefixed file at
the identity root. Recovery and session capabilities own separate outbox claim policies
while sharing one serialized RabbitMQ adapter. Profile handlers and cleanup workers
remain pending.

- `app/main.py` is the process entrypoint and exposes the application created by
  the factory.
- `app/core` owns configuration, application composition, health behavior, and
  technical policy shared by concrete modules.
- `app/db` owns the SQLAlchemy engine, operation-scoped sessions, declarative
  model metadata, and database lifecycle.
- `app/integrations` contains adapters for external systems when a concrete use
  case requires them.
- `app/modules/<context>/<capability>` owns a vertical business capability. Routers
  handle transport, services coordinate use cases, repositories implement persistence,
  schemas define transport data, and models define owned database state.

Business rules belong in their owning module, not in the application factory,
health checks, SQLAlchemy adapters, or route handlers.

## Directed user blocks

`identity/blocks` owns a directed `(blocker_user_id, blocked_user_id)` relation.
The composite primary key makes repeats converge, and a database check rejects a
self-relation even outside the normal service path. Both columns reference Users
accounts with restricted deletion. Public commands derive the blocker from the
strict Gateway identity context; clients never choose the relation owner.

Blocking verifies that the target exists and inserts with conflict-ignore in one
transaction. Unblocking deletes only that caller-owned edge and is idempotent.
The caller may read one target state or a bounded newest-first page of their own
relations. Page cursors are scoped to the caller and resolve current committed state;
removing an anchor requires a fresh first page. These operations do not copy profile
data, delete prior conversations, or mutate Communications state.

`POST /internal/v1/contact-decisions` is a synchronous, service-authenticated query.
For initiator B and recipient A, it denies exactly when `(A, B)` exists. The response
contains only `allowed`, which avoids exposing the identity of a blocker to clients.
Communications remains responsible for applying that decision before new direct
messages and private calls, plus its own existence, admission and lifecycle policy.
The private route uses a credential separate from Gateway ingress and rejects
unauthenticated requests before body parsing. See
[ADR 0010](adr/0010-directed-user-blocks-en.md).

## Authentication and session identity

`POST /api/v1/users` validates and normalizes account input, hashes the password with
bounded Argon2id work, and atomically inserts the user, profile, and first session.
The database email constraint selects one winner for concurrent duplicate attempts.
Registration returns the same access token and exclusive cookie/body refresh delivery
as login, but only after the transaction commits. The registration rationale is
maintained in [ADR 0003](adr/0003-account-registration-en.md).

If a response is lost after that commit, Users cannot reconstruct the initial refresh
credential because it stores only its hash. The client may use the existing login
contract to obtain a distinct session for the same account; this does not create
another user or profile and does not change the `409`/`422` registration contract.
Gateway and the shared client restrict that recovery to the documented registration
timeout boundary in [Gateway ADR 0005](../../discordia-gateway/docs/adr/0005-registration-outcome-recovery-en.md).

Registration policy, HTTP translation, schemas, and atomic persistence live together
under `identity/accounts`. Login and later session-lifecycle policy, transport, schemas,
and SQL live under `identity/sessions`; `delivery.py` owns the cookie/body credential
delivery policy reused by registration and login. The reasons for this capability
layout are maintained in [ADR 0005](adr/0005-capability-packages-inside-identity-en.md).

`POST /api/v1/users/sessions` authenticates normalized email/password credentials,
creates a seven-day database session, and returns a 15-minute RS256 access token.
Browser refresh tokens use an HttpOnly cookie; native refresh tokens use response-body
delivery for platform secure storage. Only the SHA-256 refresh-token hash is stored.
The application service depends on a login unit-of-work contract rather than
SQLAlchemy. Its initial account snapshot releases the database connection before a
bounded worker-thread Argon2id check; a fresh transaction owns the locked recheck and
session insert.

That same locked transaction keeps the per-account password lockout stored on the
`users` row. A wrong password for an existing account commits one more failure and
the fifth sets a 15-minute lock; a correct password outside a lock, or a password
reset, clears both fields. Every rejection, including a locked account, is the same
`401 invalid_credentials`. Gateway's per-IP limit bounds one client; this limit
bounds guesses against one account from any number of clients. The reasons and the
accepted lockout-by-a-stranger cost are in
[ADR 0015](adr/0015-per-account-password-login-lockout-en.md).

`POST /internal/v1/session-validations` resolves Gateway-verified user/session/version
claims against current account status, security version, expiry, and revocation.
Refresh conditionally rotates the hash without extending the seven-day session, and
logout commits revocation with one outbox event. Cookie mutations require an exact
allowed browser origin.

The session-revocation publisher claims only committed `users.session_revoked.v1`
rows. Broker failure reschedules the stable event with bounded backoff; confirmation
marks it published. Delivery is at-least-once, so Communications treats repeated
revocations as idempotent socket eviction. This event path is asynchronous and exists
for already-upgraded connections; Gateway's per-request Users validation remains the
synchronous authority for new traffic.

The issuance/key rationale is maintained in [ADR 0001](adr/0001-authentication-and-session-identity-en.md);
validation, rotation, revocation, origin, and concurrency decisions are maintained in
[ADR 0002](adr/0002-session-validation-refresh-and-revocation-en.md).

## Device-bound PIN authentication

`identity/pin` adds an alternate native authentication factor without adding a second
session system. Enrollment requires the canonical Gateway-authenticated user ID and
locks the active account before inserting one credential for that installation. Login
uses possession of the returned random credential plus knowledge of its numeric PIN,
then creates the same `sessions` row, refresh credential, RS256 access token, expiry,
and lifecycle behavior as password login.

The client-visible device credential is 256 random bits encoded as canonical unpadded
Base64URL. Persistence keeps its SHA-256 lookup key and an Argon2id hash of a
length-prefixed credential/PIN binding. Hashing the PIN alone was rejected because a
six-digit value would be cheap to test offline after a database disclosure. The
credential never becomes a stable public device identifier and is returned only at
enrollment for Android secure storage.

Authentication releases its snapshot connection before Argon2id work. The write phase
locks the account first and credential second, rechecks credential hash, PIN hash,
active account and enrolled security version, then updates failure state or inserts a
session. Five failures set a 15-minute persistent lock on that credential. A valid PIN
cannot bypass an active lock; after expiry, a failure starts a new window and a success
clears it. Password reset, suspension and other security-version transitions invalidate
older enrolled credentials without copying revocation state into a second table.

Multiple installation credentials may coexist and one device's failures do not lock
the others. Device inventory, remote credential removal, hardware attestation, Web PIN
access, Gateway route exposure and Android presentation remain outside this Users
subissue. See [ADR 0012](adr/0012-device-bound-pin-authentication-en.md).

## TOTP challenges and recovery codes

`identity/two_factor` owns the account's optional TOTP configuration and the proof
between password verification and session creation. A configuration is either pending
with a ten-minute expiry or active with a confirmation time and last accepted TOTP
counter. The TOTP seed is encrypted with account-bound AES-256-GCM and a dedicated
runtime key. Recovery codes contain 128 random bits; only their SHA-256 digests are
stored, because Users never needs to recover their plaintext.

Password login reads active state with the account snapshot and rechecks it while
locking the account. An active configuration changes the transaction outcome: it
inserts a digest-only five-minute challenge with the requested refresh delivery and
does not insert a session. The challenge is the opaque, one-time proof that the
password already succeeded and records the security version that was proven. Password
reset, suspension, or another intervening security transition therefore invalidates
it. Pending enrollment never changes login.

Second-factor verification resolves the challenge owner without locking, then locks
account, challenge, configuration, and a matching recovery-code row in that order.
A winning transaction consumes the challenge, advances the TOTP replay counter or
consumes the recovery code, and inserts the normal session together. A concurrent
attempt therefore cannot reuse either proof. Wrong codes increment a persistent
per-challenge counter; the fifth consumes the challenge without creating a session.
Expired, stale, exhausted, or already-consumed challenges fail closed.

Disabling verifies the current password outside the transaction, then locks and
rechecks the unchanged account before deleting all 2FA state. It deliberately leaves
existing sessions intact. TOTP does not apply to Google or PIN login in this scope.
Gateway routing, client QR rendering, and Web/Android interaction remain with their
owning repositories. See [the HTTP contract](two-factor-authentication.md) and
[ADR 0013](adr/0013-totp-challenges-and-recovery-codes-en.md).

## Administrative account suspension

`identity/administration` owns the Users-side policy for staff changes to global
account state. Its router consumes the same strict, Gateway-authenticated user ID as
the profile capability and accepts exactly one canonical Gateway-provided staff flag.
Gateway is responsible for stripping public identity headers, but Users remains the
authorization owner: a non-staff actor is rejected before target discovery.

For `POST /api/v1/users/admin/{user_id}/suspensions`, the service opens one
Users-owned transaction and locks the target account before session rows. It then
changes an active account to `suspended`, advances `security_version`, revokes only
previously active sessions with reason `suspension`, records one staff-attributed
`AccountAction`, and stages one `users.session_revoked.v1` outbox row per changed
session. The account-first order matches login, refresh, and password reset: a login
that committed first is included in the revocation, while a login that waits must
recheck the now-suspended account. A repeated or concurrent request observes the
locked suspended state and performs no duplicate write.

The database transaction makes the account state, audit record, session revocations,
and durable event intent atomic. RabbitMQ publication and Communications socket
eviction are asynchronous and at-least-once; their consumers must remain duplicate
tolerant, and a temporary broker failure can delay eviction of an already-open socket.
Gateway's uncached current-session validation remains the synchronous boundary for
new protected HTTP requests and WebSocket handshakes. The complete rationale is in
[ADR 0002](adr/0002-session-validation-refresh-and-revocation-en.md).

## Password recovery

`POST /api/v1/users/password-recovery-requests` normalizes and validates the submitted
email, then returns one generic non-cacheable `202` result for every valid known,
unknown, suspended, or throttled account. Recovery is disabled by default so current
deployments do not require a shared secret before Infra wires the complete flow.
Gateway exposure as an unauthenticated route and its recovery-specific edge limit are
still pending, so application clients cannot use this direct Users contract yet.

For an eligible active account, `identity/recovery/service.py` locks the account,
enforces one accepted issuance per minute, and prepares a 256-bit bearer with an exact
one-hour expiry. `identity/recovery/repository.py` revokes the prior outstanding token,
cancels and erases any still-unpublished predecessor email work, and inserts the new
token hash plus outbox row in the same transaction. The account lock serializes
competing requests and account security changes; rollback leaves the predecessor usable
and publishable.

`identity/recovery/security.py` stores no usable bearer. It seals the normalized
recipient and unpadded-Base64URL token using the dedicated AES-256-GCM key and the version-one
associated-data contract maintained in Notifications
[`ADR 0001`](../../discordia-notifications/docs/adr/0001-recovery-email-delivery-en.md).
The stable outbox ID becomes the event ID; JSONB contains only reset ID, expiry,
envelope version, and nonce, while existing typed columns retain ciphertext and key ID.
The recovery publisher locks one due row, publishes the stored protected content with
RabbitMQ confirmation, and atomically records success or a bounded retry. Confirmed,
expired, and invalid rows lose their protected bytes. Publication is at-least-once:
confirmation followed by a database rollback can duplicate the stable event, which
Notifications deduplicates. The rationale and failure timeline are maintained in
[ADR 0007](adr/0007-recovery-outbox-publication-en.md). DIS-113 owns atomic token
consumption, password replacement, session revocation, and security-version advancement.
The request-acceptance rationale, concurrency rules, and rejected alternatives are
maintained in [ADR 0004](adr/0004-password-recovery-request-acceptance-en.md).

`POST /api/v1/users/password-resets` consumes the reset ID plus canonical bearer and
returns a non-cacheable `204` without creating a replacement session. The application
validates confirmation and the same password policy as registration, then performs
bounded Argon2id hashing before database work. The application service also decides the
locked token's validity and explicitly orders token consumption, password replacement,
security-version advancement, session revocation with reason `password_reset`, and the
creation of standard revocation events. The repository exposes the account-first locks
and individual reads/writes needed to execute that sequence in one atomic transaction;
it does not hide the reset policy behind one persistence call.

Old access tokens fail current-session validation through their stale security version;
old refresh credentials fail through explicit session revocation. Invalid, expired,
revoked, consumed, unknown, and mismatched links share one safe response. Consumption is
wired independently of issuance configuration so disabling new email work does not cancel
an already-issued one-hour link. The detailed contract, rejected alternatives, and code
walkthrough are maintained in [ADR 0006](adr/0006-password-reset-consumption-en.md).

## Administrative account discovery

`identity/administration` owns `GET /api/v1/users/admin` and
`POST /api/v1/users/admin/{user_id}/reactivations`, independently of account
registration and own-profile editing. The service authorizes the
Gateway-confirmed global staff actor before reading a cursor or accounts. Its
`AdministrativeActor` and `StaffRequiredError` are the shared administrative
contract reused by reactivation; suspension behavior remains separate.
The shared canonical user-ID dependency lives beside ingress authentication in
`core/gateway_auth.py` and is also used by profiles.

Gateway already validates current sessions, removes forged identity headers and
injects current staff state. Users requires one canonical staff boolean and user
UUID within the existing trusted ingress. Missing/ambiguous headers fail closed;
non-staff cannot enumerate emails. No JWT revalidation or second cross-service
call is introduced. Direct access requires the configured ingress credential or
local network isolation, exactly as existing profile routes do.

The repository projects only account ID, email, display name, account state and
creation time from Users-owned account/profile rows. Search is a literal,
case-insensitive prefix of email OR display name, combined with optional state.
PostgreSQL lowercases the pattern and display name under the same collation;
already-normalized email stays bare to preserve its existing prefix index.
Wildcard/escape characters are escaped, and a null character is rejected at
transport. Existing indexes support the bounded query without a schema change.

Pages select `limit + 1` rows ordered by descending `(created_at, id)` and expose
only the requested page, with its final UUID as continuation when a lookahead
exists. Cursor resolution applies the same search and state filters. Renaming,
removing or changing state on an anchor can require a fresh first page with `422`.
Cursor and page reads are separate statement snapshots and do not lock accounts
or promise consistency across requests. There is no unbounded count, copied
profile projection, N+1 lookup, or disclosure of credential/security/audit fields.

The [administrative contract](../README-en.md#administrative-user-listing) documents
parameters and safe, non-cacheable errors. The isolated Users/Gateway runner uses
real authentication and existing routing, without changing other repositories.

## Staff investigation dossier

`identity/administration` also owns `GET /api/v1/users/admin/{user_id}`, the Users
part of a Backoffice investigation dossier. The service reuses the administrative
staff actor and authorizes before reading the target, so non-staff callers cannot
probe account existence. Its repository reads the directory projection, activity
days and `account_actions` without locks as separate bounded statements; the dossier
is a current observation, not one snapshot.

Activity is restricted to the last 30 UTC days so the `(day, user_id)` primary key
bounds the scan; there is no per-user activity index and a lifetime "last seen" read
would scan all history. The singleton coverage boundary lets clients separate unknown
days from inactive ones. Account actions use their `(user_id, created_at, id)` index
and join the actor's current display name from the same owner. Security versions and
reasons stay private. Servers and Communications serve their own dossier parts and
Backoffice composes them; Users never calls them.

## Administrative account reactivation

Account reactivation authorizes staff before target discovery, then holds the
account row lock for the entire transition. The application decides whether the
account needs changing; the SQLAlchemy adapter exposes individual writes and one
transaction context. Changing `suspended` to `active`, advancing the security
version, recording the staff audit action, revoking residual sessions and staging
their standard revocation events commit or roll back together. Account-first
locking matches login, refresh and password reset, serializing their decisions.

The version advance invalidates prior access tokens, but refresh otherwise uses
the account's current version. Therefore reactivation also explicitly revokes any
remaining sessions with reason `suspension`, preserving rows already revoked.
Only newly revoked sessions receive outbox events through the existing builder
and publisher. Already-active accounts are no-ops: retries cannot duplicate audit
or revoke a subsequent login. Reactivation does not issue credentials. The
isolated Users/Gateway runner verifies this contract using fixture-only suspension,
without requiring the separate administrative suspension endpoint.

## Operator staff grant

`identity/administration/grant_staff.py` is the one administrative transition
without a staff actor and without a route: a command an operator runs to give an
existing account, found by normalized email, global staff authority. It exists
because every HTTP transition requires a staff caller, so the first one cannot be
created through the API. Its authority is possession of the database migration
settings; nothing in the application factory or startup imports it.

The command only composes a one-shot engine and translates outcomes into exit
codes. `grant_staff_by_email` in the administration service owns the policy and
the SQLAlchemy adapter owns the writes, in the same account-first transaction as
suspension and reactivation: set `is_staff`, advance `security_version`, record a
`staff_granted` action with origin `bootstrap` and no actor at the new version,
revoke open sessions with reason `staff_change`, and stage their standard
revocation events. The version advance is required as well as wanted, because
`account_actions` allows one action per account version. An account that is
already staff is a no-op. Usage is in the
[README](../README-en.md#granting-platform-staff).

## Persistence and lifecycle

Users owns the `discordia_users` PostgreSQL database. API operations use the
runtime identity and a fresh scoped session; Alembic uses a separate migration
identity. Importing modules must not connect to PostgreSQL, and application
startup must not call `create_all()` or apply migrations.

The application owns one reusable engine and disposes it during shutdown.
`/livez` reports process health without external I/O. `/readyz` checks PostgreSQL
with a bounded timeout, checking the expected Alembic revision and required table
presence. It does not audit every column, constraint, index or grant.

## Authenticated public-profile read

The existing profile capability owns a separate minimal read alongside own-profile
editing and batched summaries. `ProfileService.get_public_profile` accepts only
an active account. `find_public_profile` joins the account/profile primary keys
and selects only public identity fields plus internal account status in one
operation-scoped SQL snapshot. No account row, email, credentials or own-profile
DTO is serialized. The detached public result drops status before transport;
unknown/suspended accounts share404, while SQL dependency failures are safe503.

The read performs no media access, upload, write or cross-service call. Its
snapshot does not promise a distributed lease against a concurrent suspension.
Gateway authenticates the observer, Servers independently intersects current
memberships, and existing Communications presence supplies effective activity.
See [ADR0014](adr/0014-public-profile-visibility-en.md) and the
[canonical contract](../../discordia-infra/docs/contracts/public-profile-v1.md).
No schema, environment or dependency change is required.

## Own-profile updates

`POST /api/v1/users/profile-names` reuses the profile module and trusted Gateway
identity dependency. Any authenticated account may resolve 1–50 explicit IDs to
current display names, custom statuses and nullable avatar references; channel authorization remains outside this operation.
The service bounds input before deduplication and restores first-requested order.
The repository selects only profile IDs, names, custom statuses and avatar references in one query; unknown profiles are
omitted. Responses are non-cacheable, with no copied identity data or new persisted projection.
See [ADR 0009](adr/0009-authenticated-profile-name-lookup-en.md) for the visibility tradeoff.

`profile/router.py` consumes the Gateway-verified user header, never the stripped
bearer token. The existing ingress middleware authenticates Gateway on public
production deployments. Local deployments with no ingress credential rely on
network isolation and must not expose the diagnostic backend port publicly.

The profile service validates text, checks existence, then uploads an immutable
avatar before one repository transaction locks and updates supplied fields.
Repository contracts keep SQLAlchemy out of application policy. Responses capture
that transaction's snapshot before releasing the lock; an empty PATCH is read-only.
`profiles.custom_status` stores at most 64 Unicode code points, trimmed before
persistence. Empty means absent and explicitly clears; omitted means preserve.
It shares the name's authenticated visibility and HTTP refresh semantics, with
no presence projection, expiry, or new event. Migration `0007_custom_status` adds
the non-null empty-default column and advances readiness; migrate Users before
clients. No environment variables change.
Cloudinary receives credentials per operation, with bounded worker concurrency
and socket deadlines. Pillow validates uploaded content before external writes.
See [ADR 0008](adr/0008-profile-updates-and-avatar-storage-en.md).

## Google identity and session establishment

`identity/federation` owns single-use challenges, verified Google identity and
first-link policy. Its service proves the existing account's password before
linking and rechecks security state under the existing account-first lock order.
New accounts have no password hash. It reuses the existing session issuers,
delivery and lifecycle; provider tokens are never stored. The Google adapter
fetches only Google's public signing keys outside database transactions.

```mermaid
sequenceDiagram
    participant C as Web or Android
    participant U as Users through Gateway
    participant G as Google sign-in
    participant DB as Users PostgreSQL
    C->>U: Request login challenge
    U->>DB: Store nonce digest and five-minute expiry
    U-->>C: Challenge and nonce
    C->>G: Sign in with nonce
    G-->>C: Signed identity proof
    C->>U: Proof, challenge, optional first-link password
    U->>U: Verify Google proof and any required password
    U->>DB: Recheck account; commit link, consumed challenge and session
    U-->>C: Normal Discordia session
```

[ADR 0011](adr/0011-google-login-and-account-linking-en.md) records alternatives and
[Google login](google-login.md) defines the public contract and configuration.

## Global activity metrics

Staff reads `GET /api/v1/users/admin/metrics?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD`
through Gateway. Users unions successful session creation with unique validated
user/day rows and counts distinct people over the entire interval. Every successful
sign-in also materializes its activity day in the same transaction, so credential
cleanup preserves participation history. HTTP validations and WebSocket handshakes
count, not a continuing idle socket.

Apply migration `0006_global_activity_metrics` with old processes drained before
starting this image. It adds empty activity/coverage tables, a global sign-in time
index, insert/select-only activity grants and read-only coverage. Readiness requires
the new revision, objects and stored coverage. History is not backfilled; partial
periods are explicit and a destructive downgrade is refused.

Optional `DATADOG_SITE` / `DATADOG_API_KEY` enable five-minute daily gauges. Users alone
accepts `DATADOG_EMBED_BASE_URL` / `DATADOG_EMBED_CREDENTIAL` as a complete optional pair
for `GET /api/v1/users/admin/metrics/datadog-embed`. Credentials remain server-only;
signed single-use URLs are non-cacheable and must never be logged or persisted.
The [shared contract](../../discordia-infra/docs/contracts/global-metrics-v1.md) and
[Datadog setup](../../discordia-infra/docs/observability/datadog.md) define coverage,
configuration, provider limitations, rollout and integrated acceptance.

For local development, Infra's optional `datadog-local` profile selects the fixed
HTTP emulator using `DATADOG_LOCAL_EMULATOR_ENABLED`. Every environment other than
`development` rejects that switch, including when intake is disabled. Local exports
reconcile real owner data every five seconds; production keeps 300 seconds. The
emulator caches aggregates only and owns no domain persistence or migration.

## Internal recipient directory

The accounts capability provides a service-authenticated primary-key existence
query for Communications, using Users' request-scoped SQLAlchemy session. It returns
only a boolean without copying identity data into Communications. Suspended accounts
still exist; session validation and private block decisions retain their independent
contracts. The internal middleware rejects missing, duplicate, wrong or unconfigured
credentials before the existence body is parsed. No database write, migration or
public Gateway route is involved. See the [contract](../README-en.md#internal-recipient-existence).

### Activity preference ownership

Users owns the authenticated account's manual activity preference, separately from
custom status. Profile writes serialize on the existing row lock; a real transition
increments its dedicated revision and adds an identity outbox row in the same
transaction. Trusted Communications reads bounded snapshots over the internal service
credential; `profile-names` intentionally excludes this private choice.

The preference publisher shares the confirmed RabbitMQ adapter but claims only its
own event type. Its locked, bounded attempts persist retry state, and a confirmation
followed by a failed database commit can produce duplicates. Events are hints rather
than a complete snapshot: Communications must requery Users after interruptions and
ignore older revisions. Presence calculation and socket distribution belong to
Communications, not Users. See the Infra
[activity preference contract](../../discordia-infra/docs/contracts/activity-preference-v1.md).

## Declared platform status

Users owns a separate `platform_status` module and retained PostgreSQL incidents.
Current authenticated accounts read; current platform staff publish and resolve.
Apply `0009_platform_incidents` before starting this version; readiness expects that
head. Runtime cannot delete incidents; rollback preserves retained records.

## Live cues to connected clients

Revision `0011_live_dispatch` lets `identity_outbox` hold `users.live_dispatch.v1`
rows (it only widens the event-type check). Users writes one in the same
transaction as the change it announces, and `app/modules/live` publishes it to
`discordia.events`; Communications relays it over the session socket
(`discordia-infra/docs/contracts/realtime-gateway-v1.md`).

| Client event | Written when | Audience | Data |
| --- | --- | --- | --- |
| `user.profile.updated` | name, description, avatar or custom status is edited | everyone | `user_id` |
| `user.blocks.changed` | the account blocks or unblocks someone | the blocker's own sessions | none |
| `platform.status.changed` | an incident is first published or first resolved | everyone | none |

Every cue tells clients to read again through the existing endpoints; none
carries state, so visibility rules stay in those reads and a lost or repeated
cue cannot leave wrong data on screen. The blocked account is never told. Live
rows are published without mandatory routing, deleted once RabbitMQ confirms
them, and dropped after five failed attempts, because a late cue is old news
and clients re-read on reconnection. Apply `0011_live_dispatch` before starting
this version: readiness expects that head. The downgrade deletes pending live
rows and restores the previous check.

## Outbox wake-on-commit

Revision `0010_outbox_notify` adds a statement-level `AFTER INSERT` trigger on
`identity_outbox` that calls `pg_notify('identity_outbox', '')`. PostgreSQL delivers
the notification only when the inserting transaction commits. One dedicated
connection per process listens for it (`app/db/outbox_wake.py`) and wakes the
recovery, session-revocation and activity-preference publishers, so an event leaves
right after its commit and an idle process issues no periodic outbox query.

The notification is a hint, not the record of work: the outbox table stays the
source of truth. Publishers also wake on every (re)connection of the listener, for
a retry they scheduled themselves, and on a safety sweep.
`RECOVERY_PUBLISHER_POLL_INTERVAL_SECONDS` and
`SESSION_REVOCATION_PUBLISHER_POLL_INTERVAL_SECONDS` now set only that sweep
(default 30 seconds); a deployment that still sets them to `1` keeps polling every
second. Apply `0010_outbox_notify` before starting this version: readiness expects
that head and the enabled trigger. The downgrade drops only the trigger and its
function. No new environment variable or dependency is required.

The [shared contract](../../discordia-infra/docs/contracts/platform-status-v1.md) records the flow, retry semantics,
status precedence and coordinated rollout. No environment variables are added.

## Observability

Three modules in `app/core` implement the log, correlation and tracing rules shared
by Discordia's backend services. They add no business behaviour, no HTTP body
member and no event field.

**Logs (`app/core/logs.py`).** `app/main.py` installs one JSON formatter on the root
logger before the application is created and makes Uvicorn's loggers propagate to
it, so every line of the process has the same members. This is done in the process
entrypoint, not in the application factory, because it changes process-wide state
and Uvicorn offers that one moment between installing its own handlers and writing
its first line. `LOG_LEVEL` is read by a small settings class of its own for the
same reason: logging must work before the full settings object is validated.

Users handles credentials, recovery links and second factors, so the formatter
removes the leaks that do not depend on a call site. Access lines are rebuilt from
method, path and status without the query string (the staff account search takes
an email or name prefix in `q`) and without the peer address. Structured `extra`
fields are emitted only for `app.*` loggers and cannot replace a shared member.
`LOG_LEVEL` applies to `app.*` only; library loggers stay at `WARNING` and Uvicorn
at `INFO`, so unreviewed third-party debug output is never one variable away from
the log stream. Call sites follow one rule: identifiers and outcomes, never an
email, password, token, code, recovery proof, credential header or request body.
An unknown recovery address or a rejected password is logged without any account
identifier, matching the indistinguishable public response.

Info lines mark the identity use cases after their transaction commits:
registration, password/PIN/Google/second-factor login outcome, session refresh,
logout and revocation, recovery request and password reset, second-factor
enrollment and removal, and staff suspension or reactivation (logged where the
audit row is staged, which only a real transition reaches). Debug lines mark the
integration boundaries: RabbitMQ connection and confirmed publication, the outbox
`LISTEN` connection, Google proof verification and avatar storage. Password login
is logged in the session router rather than in `LoginService`.

**Request correlation (`app/core/request_context.py`).** A plain ASGI middleware,
registered last so it also wraps the Gateway and internal-service credential
checks, accepts one well-formed `X-Request-ID` or creates a UUID4, keeps it in a
context variable for the duration of the request and returns it in the response
header. The accepted alphabet and length stop a caller that reaches the backend
port directly from injecting text into the log stream. The value stays bound when
a request fails with an unhandled exception, so the server's traceback line names
its request; Starlette writes that generic 500 response outside every registered
middleware, so it has no `X-Request-ID` from Users (Kong adds its own).

Users calls no other Discordia service, serves no WebSocket and consumes no
events, so there is nothing to forward the identifier to. Events are published
only by background outbox workers, outside any request: no AMQP `correlation_id`
is set, the JSON envelope is unchanged, and `identity_outbox` has no metadata
column to persist the identifier without a migration. A request is joined to its
events through `event_id`, which the request logs when it stages a recovery or
session-revocation event and the publisher logs at Debug when RabbitMQ confirms
it. Live-cue and activity-preference rows are not logged when staged.

**Tracing (`app/core/tracing.py`).** OpenTelemetry is wired but inert unless
`OTEL_EXPORTER_OTLP_ENDPOINT` is present in the process environment; the factory
then builds one `Tracing` object. Without it, no tracer provider, exporter thread
or library patch exists. The provider is passed to each instrumentation
explicitly instead of being installed globally, so one process can build several
applications (as the tests do) without sharing exporter state. FastAPI is
instrumented when the application is built; the OTLP/HTTP exporter (batched on
its own thread) and the SQLAlchemy, `httpx`, `urllib3`, `urllib` and aio-pika
instrumentations start with the lifespan and are removed when it ends.

SQL is traced through SQLAlchemy because its asyncpg dialect uses prepared
statements, which the asyncpg instrumentation does not observe; spans hold the
statement text with placeholders, never bound values. Server spans exclude the
`/livez` and `/readyz` probes and the per-message ASGI child spans, and their
request target is stored without the query string. The aio-pika instrumentation
adds W3C trace-context entries to AMQP message headers, not to the JSON envelope;
because publication happens in a background worker, those spans start their own
trace instead of continuing the request's. The local development avatar origin is
called through `http.client` and is not traced. Flushing at shutdown waits for
the collector for at most the OTLP export timeout.

The Datadog daily gauges (`app/integrations/datadog.py`) are a product metric,
not request telemetry, and are unchanged.
