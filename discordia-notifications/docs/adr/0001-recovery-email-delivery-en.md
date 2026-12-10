> English translation of [`0001-recovery-email-delivery.md`](0001-recovery-email-delivery.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0001: Protected password-recovery email delivery

- Status: Accepted
- Date: 2026-09-15
- Issue: DIS-115
- Amended: 2026-09-16 by DIS-148
- Related: DIS-112, DIS-113, DIS-147, DIS-148, DIS-114

## Context

Users owns accounts, credentials, reset tokens, and sessions. Notifications owns email
delivery and its delivery history. A password-recovery message must cross RabbitMQ without
putting the recipient address or bearer reset token in ordinary event JSON, logs, or durable
plaintext. The workflow must also avoid sending expired links and must record what happened
around SMTP without claiming that broker and email delivery are exactly once.

The Users authentication and session decisions remain canonical in
[ADR 0001](../../../discordia-users/docs/adr/0001-authentication-and-session-identity-en.md)
and [ADR 0002](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-en.md).
This decision does not duplicate or replace them.

## Ownership and session consequences

Notifications never authenticates a session and never decides whether a reset token can be
used. Users creates a random reset token, stores only its SHA-256 lookup hash, limits it to one
hour, and will atomically consume it with the password change. The approved recovery design
also revokes existing sessions and increments the account security version during that reset.
Gateway's per-operation Users validation then rejects access tokens carrying the old version.

Notifications uses the expiry only as a delivery guard. A message sent just before expiry can
arrive afterward; Users remains the authority and rejects the expired link.

```mermaid
sequenceDiagram
    participant U as Users
    participant R as RabbitMQ
    participant N as Notifications
    participant D as Notifications PostgreSQL
    participant S as SMTP
    participant C as Client

    U->>R: users.password_recovery_requested.v1
    R->>N: protected recovery event
    N->>D: insert job, then claim attempt + lease
    N->>N: authenticate/decrypt in memory; recheck expiry
    N->>S: send stable Message-ID and recovery link
    S-->>N: accepted or failed/unknown
    alt SMTP accepted
        N->>D: complete attempt + job; erase protected payload
        S-->>C: recovery email
        C->>U: reset ID + bearer token + new password
    else known transient and another attempt fits
        N->>D: complete attempt; schedule retry; retain protected payload
    else terminal outcome
        N->>D: complete attempt + job; erase protected payload
    end
    Note over U: token validity and session invalidation belong to Users
```

## Event and encryption contract

The existing event type remains `users.password_recovery_requested.v1`. Its visible payload
contains `user_id`, `reset_id`, `expires_at`, and a `protected_envelope` with `version`,
`key_id`, a 12-byte unpadded-Base64URL nonce, and bounded ciphertext with its GCM tag.

The decrypted version-one JSON is deliberately small:

```json
{
  "recipient_email": "learner@example.com",
  "reset_token": "<43-character unpadded Base64URL value>"
}
```

The token decodes to exactly 32 random bytes. The address must already be normalized by Users.
Both values exist as plaintext only during one delivery attempt.

Version one uses AES-256-GCM with a 128-bit authentication tag. It authenticates the following
UTF-8 lines, with `\n` between lines and no trailing newline:

```text
users.password_recovery_requested.v1
<event UUID>
<user UUID>
<reset UUID>
<expiry epoch seconds>
<expiry nanoseconds>
```

Using epoch components avoids Python/Kotlin timestamp-format differences. Authentication binds
the encrypted recipient/token to the event, user, reset flow, and expiry, so moving ciphertext
between otherwise valid events fails closed. DIS-147 must produce this exact contract and reuse
the same nonce/ciphertext for publication retries.

The first deployment accepts one configured key ID and one dedicated 32-byte key. The outer key
ID still makes a mismatch explicit. A multi-key rotation ring is deferred until rotation is a
current requirement; silently trying unrelated keys was rejected because it hides configuration
errors and complicates failure diagnosis.

## Durable state and transaction boundaries

The existing V1 schema is sufficient. `protected_payload` stores the canonical serialized
protected envelope as `bytea`; `encryption_key_id` keeps its indexed key reference. The
32-byte fingerprint covers the normalized known event fields. Equal event/reset redelivery is a
no-op or resumes an unclaimed pending job; reuse with changed immutable data is a permanent
conflict.

Intake, claim, and completion are three short PostgreSQL transactions:

1. Intake uses PostgreSQL time to insert the protected job before broker acknowledgement.
   Already-expired work is recorded as `expired` without retaining protected bytes.
2. Claim locks the job, checks expiry and due time, changes it to `sending`, assigns a bounded
   lease, and inserts the next numbered attempt as `started` atomically.
3. Completion locks the same lease and always finalizes the attempt. A retry returns the job to
   `pending` and retains ciphertext/key references; a terminal disposition finalizes the job and
   erases them atomically.

Decryption and SMTP happen between transactions. Keeping network I/O outside a database
transaction prevents a slow provider from holding row locks or connections.

## Link and SMTP decisions

Notifications owns the email presentation and constructs the link from a configured client base
URL. `reset_id` and `token` are placed in the URL fragment. Browsers do not send fragments in
ordinary HTTP requests, reducing exposure through web-server access logs; DIS-116 and DIS-117
must read and clear that fragment before calling Users.

The first template is plain text. This avoids an unnecessary HTML escaping/rendering boundary.
The stable SMTP `Message-ID` is derived from the nonsensitive event ID. `sent` means only that
SMTP accepted the message; it does not promise inbox placement.

Recovery delivery is disabled by default. Enabling it requires a valid sender, base URL, key ID,
key, and bounded lease. DIS-114 owns supplying matching secrets and enabling the real local
Users-to-Mailpit path.

## Failure classification and retry state machine

RabbitMQ owns transport until durable intake succeeds; PostgreSQL owns delivery after intake.
The listener keeps automatic acknowledgement, so returning after a successful insert, exact
duplicate, expiry, or persisted retry acknowledges the broker delivery. Malformed or conflicting
work and terminal failures discovered during that original listener call are rejected to the
dead-letter queue. Once a transient result has been persisted, the broker message is acknowledged;
a later scheduled permanent or unknown result therefore exists only in the PostgreSQL job and
attempt history because there is no broker delivery left to reject. PostgreSQL is the inspection
record for those post-ack outcomes. A redelivery with the same immutable fingerprint observes or
resumes the existing job instead of inserting another.

SMTP classification uses typed Spring Mail failures and structured Angus SMTP response codes,
never provider message text. Permanent evidence takes precedence in an aggregate failure, and a
failure is transient only when every terminal cause is known to be safe to retry:

| Observation | Attempt | Job | Protected material |
| --- | --- | --- | --- |
| SMTP acceptance | `sent` | `sent` | erased |
| SMTP 4xx or connection failure before sending | `transient_failure` | `pending` when another attempt fits | retained only for that retry |
| SMTP 5xx, authentication, invalid address/message, invalid protected envelope | `permanent_failure` | `failed` | erased |
| No definitive response after sending may have begun | `unknown` | `failed` | erased |
| Request expires before SMTP | `permanent_failure` with an expiry outcome code | `expired` | erased |

There are at most five attempts. Known-transient failures after attempts one through four use
persisted delays of 1s, 2s, 4s, and 8s. A retry time must be strictly before reset expiry; if the
next delay reaches expiry, the job becomes `expired` immediately. This policy is intentionally
code-owned rather than runtime-configurable so every instance applies one inspectable rule.

A bounded scheduled worker polls once per second and processes at most ten actionable jobs per
run. It selects due `pending` jobs and expired `sending` leases with `FOR UPDATE SKIP LOCKED`, so
multiple instances skip rows another instance already owns. SMTP remains outside the claim and
completion transactions. PostgreSQL `CURRENT_TIMESTAMP`, rather than an instance's application
clock, decides intake expiry, pre-SMTP expiry, due work, expired leases, completion ownership, and
the absolute retry deadline. A worker supplies only the code-owned retry duration, so clock skew
cannot move a retry earlier/later or erase otherwise-valid work.

When a lease expires, the worker atomically marks the abandoned `started` attempt `unknown` and,
when attempts and expiry permit, creates the next leased attempt. The old worker cannot complete
after lease expiry. If SMTP accepted before that worker crashed, the retry can send a duplicate.
All attempts reuse the event-derived `Message-ID`, which may help a provider or mailbox deduplicate
but supplies no exactly-once guarantee. The design prefers recovery from a lost worker while
making the possible duplicate visible in attempt history.

## Alternatives rejected

- Plain recipient/token fields in RabbitMQ or PostgreSQL: exposes bearer and personal data beyond
  the process that needs it.
- Let Notifications validate sessions or reset-token state: crosses the Users ownership boundary
  and cannot replace authoritative token consumption.
- Let Users render the full email: couples identity logic to notification presentation and client
  link configuration.
- Hold a database transaction open during SMTP: consumes scarce database resources and extends
  locks across an unreliable network call.
- Use RabbitMQ listener retry for SMTP: loses restart-safe due times and couples broker delivery to
  a side effect already represented as durable PostgreSQL work.
- Treat every SMTP exception as transient: can repeat permanently invalid work and hides whether
  message acceptance may already have happened.
- Never reclaim expired leases: avoids duplicates but can permanently lose an email after a worker
  crash.
- Put the bearer token in a query string: increases exposure in ordinary server and analytics
  logs compared with a client-handled fragment.

## Code walkthrough

- [`RecoveryEmailConsumer`](../../src/main/kotlin/org/discordia/notifications/messaging/RecoveryEmailConsumer.kt)
  validates the untrusted event boundary and maps permanent work to broker rejection.
- [`RecoveryEmailService`](../../src/main/kotlin/org/discordia/notifications/application/RecoveryEmailService.kt)
  shows the business sequence and the five-attempt expiry-aware backoff rule.
- [`PostgresRecoveryEmailStore`](../../src/main/kotlin/org/discordia/notifications/persistence/PostgresRecoveryEmailStore.kt)
  makes each transaction, authoritative lease, `SKIP LOCKED` claim, and abandoned-attempt
  transition explicit.
- [`AesGcmRecoveryEnvelopeOpener`](../../src/main/kotlin/org/discordia/notifications/integration/AesGcmRecoveryEnvelopeOpener.kt)
  implements the cross-language encryption/AAD contract.
- [`SmtpRecoveryEmailSender`](../../src/main/kotlin/org/discordia/notifications/integration/SmtpRecoveryEmailSender.kt)
  owns the plain-text SMTP message, stable identity, and structured failure classification.
- [`RecoveryEmailRetryWorker`](../../src/main/kotlin/org/discordia/notifications/messaging/RecoveryEmailRetryWorker.kt)
  drains bounded database-owned retry work independently of broker redelivery.
- [`RecoveryEmailWorkflowIntegrationTests`](../../src/test/kotlin/org/discordia/notifications/RecoveryEmailWorkflowIntegrationTests.kt)
  proves the actual RabbitMQ, PostgreSQL, AES-GCM, and SMTP composition.

## Consequences

- No schema migration is required. Angus Mail was already the Spring Boot runtime provider and is
  now an explicit compile dependency because classification reads its structured SMTP reply codes.
- Runtime configuration and the DIS-147 producer contract are coordinated changes.
- Plaintext delivery material is not persisted, but ciphertext must remain available until a job
  becomes terminal or later retry policy no longer needs it.
- Local end-to-end enablement remains owned by DIS-114.
