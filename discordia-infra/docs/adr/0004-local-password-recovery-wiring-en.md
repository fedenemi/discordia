> English translation of [`0004-local-password-recovery-wiring.md`](0004-local-password-recovery-wiring.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0004: Local password-recovery wiring

- Status: Accepted
- Date: 2026-09-18
- Issue: DIS-114
- Related: DIS-20, DIS-112, DIS-113, DIS-115, DIS-147, DIS-148

## Context

Users already accepts password-recovery requests, stores only a reset-token hash, and
publishes protected email work from a durable outbox. Notifications already validates,
deduplicates, decrypts, retries, and delivers that work. The local environment already
provides PostgreSQL, RabbitMQ, and Mailpit, but it did not map the feature switches,
shared recovery key, publisher settings, sender, link, or retry lease into both
processes. The isolated environment also lacked a real Notifications runtime with which
to prove the cross-repository composition.

This record explains only Infra's wiring decisions. The Users authentication/session
ADRs and the Notifications recovery-delivery ADR remain authoritative for business and
security behavior.

## Decision

### Preserve ownership boundaries

The local flow is:

```mermaid
flowchart LR
    request[Recovery request] --> users[Users]
    users --> usersDb[(Users outbox)]
    usersDb --> publisher[Users publisher]
    publisher --> rabbit[RabbitMQ]
    rabbit --> notifications[Notifications]
    notifications --> notificationsDb[(Delivery job and attempts)]
    notifications --> mailpit[Mailpit SMTP]
```

Users remains authoritative for account eligibility, reset-token validity, password
replacement, security-version advancement, and session revocation. Notifications uses
expiry only as a send guard; it does not validate or consume the bearer. RabbitMQ does
not own retry policy, and Mailpit accepting a message does not prove inbox delivery.

The Gateway recovery route and edge rate limit are not added here. DIS-114 proves the
backend delivery path through the direct Users diagnostic endpoint without expanding an
Infra issue into a public API-policy change.

### Use explicit opt-in switches

Committed examples keep recovery disabled. Local operators enable:

- `USERS_RECOVERY_ENABLED` to accept and persist new recovery work;
- `USERS_RECOVERY_PUBLISHER_ENABLED` to drain accepted Users outbox work; and
- `NOTIFICATIONS_RECOVERY_EMAIL_ENABLED` to create the queue consumer and in-process
  PostgreSQL retry worker.

Acceptance and publication are separate because stopping new token issuance must not
strand already accepted work. Notifications needs no separate retry-process switch: the
bounded scheduled worker belongs to the same process and database state as its consumer.

### Share only the dedicated protected-envelope key

Infra maps one `RECOVERY_ENVELOPE_KEY_ID` and `RECOVERY_ENVELOPE_KEY` into Users and
Notifications. The key is exactly 32 random bytes in canonical unpadded Base64URL form.
It is stored only in ignored runtime configuration and is never the Users RSA signing
key. A single configured key matches the current version-one application contract; a
rotation ring is deferred until either application owns that requirement.

The local RabbitMQ instance retains its existing single development credential and both
services reuse it. Adding broker-user provisioning solely for local separation would
expand this issue into broker authorization administration. Production must instead
grant separate least-privileged producer and consumer permissions.

### Keep authentication available during broker failure

Users receives the internal RabbitMQ address but does not gain a Compose dependency on
RabbitMQ health. Its durable outbox makes broker availability asynchronous: recovery can
return the generic accepted result and login/session operations remain available while
publication retries. Notifications waits for RabbitMQ and Mailpit at initial local
startup because those dependencies are required for its enabled delivery responsibility.

### Exercise real failure boundaries

The isolated Compose file now includes Notifications migrations and runtime, while all
databases, RabbitMQ data, keys, envelope material, and published ports remain temporary
for the assertion. The assertion proves:

1. A real Users request reaches Mailpit through both service databases and RabbitMQ.
2. Publishing the exact event twice creates one current job, one attempt, and one email.
3. A structured SMTP `451` response records a transient attempt and retains protected
   work; after the injected fault is removed, a later numbered attempt succeeds and
   terminal state erases it.
4. RabbitMQ unavailability leaves unpublished Users outbox work; after the broker
   returns, the same work is delivered.

The test does not assert exactly-once email across an expired Notifications lease. SMTP
may have accepted a message before a worker crash, and a later lease recovery can send it
again. Stable event-derived `Message-ID` values help downstream deduplication without
turning that ambiguity into a false guarantee.

## Alternatives rejected

- **Enable recovery by default with a committed key:** would commit a usable secret and
  make unrelated local startup depend on coordinated sensitive configuration.
- **Reuse the Users RSA key:** crosses signing and payload-encryption purposes and would
  spread the private authentication key to Notifications.
- **Make Users depend on RabbitMQ health:** would turn an asynchronous delivery outage
  into authentication/session downtime and contradict the outbox guarantee.
- **Add another retry container:** duplicates the Notifications in-process scheduled
  worker and introduces an unowned deployment boundary.
- **Test only with fabricated events:** misses the cross-language AES-GCM contract, Users
  outbox reconstruction, and the deployed environment mappings owned by this issue.
- **Claim exactly-once delivery:** neither broker confirmation nor SMTP acceptance can
  atomically commit with the owning PostgreSQL transaction.

## Configuration walkthrough

- `compose.yaml` maps local runtime values to the generic names expected by Users and
  Notifications. It reuses the existing RabbitMQ and Mailpit services.
- `compose.test.yaml` provides real Users and Notifications processes over temporary
  dependencies. Recovery remains disabled unless the focused assertion opts in.
- `.env.example` and `.env.test.example` document every switch and secret boundary
  without providing a usable envelope key.
- `scripts/assert-compose-contract.sh` prevents the local mappings and safe defaults from
  drifting.
- `scripts/assert-password-recovery-flow.sh` generates ephemeral RSA/AES material,
  performs the three runtime scenarios, and removes its temporary Compose project.
- `README.md`, `docs/local-infrastructure.md`, and `docs/system-architecture.md` explain
  setup, ownership, failure behavior, and the implemented communication edges.

## Consequences

- Local developers must explicitly generate one recovery key and enable all three
  switches before manual use.
- The ordinary session assertion is unaffected because recovery defaults disabled.
- The focused recovery assertion is slower than a unit test because it builds and runs
  both applications and their actual dependencies.
- No application dependency, schema migration, production deployment definition, public
  Gateway contract, or business rule changes.
