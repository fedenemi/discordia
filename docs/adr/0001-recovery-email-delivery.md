# ADR 0001: Protected one-shot password-recovery email delivery

- Status: Accepted
- Date: 2026-09-15
- Issue: DIS-115
- Related: DIS-112, DIS-113, DIS-147, DIS-148, DIS-114

## Context

Users owns accounts, credentials, reset tokens, and sessions. Notifications owns email
delivery and its delivery history. A password-recovery message must cross RabbitMQ without
putting the recipient address or bearer reset token in ordinary event JSON, logs, or durable
plaintext. The first slice must also avoid sending expired links and must record what happened
around SMTP without claiming that broker and email delivery are exactly once.

The Users authentication and session decisions remain canonical in
[ADR 0001](../../../discordia-users/docs/adr/0001-authentication-and-session-identity.md)
and [ADR 0002](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation.md).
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
    N->>D: complete attempt + job; erase protected payload
    S-->>C: recovery email
    C->>U: reset ID + bearer token + new password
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

1. Intake inserts the protected job before broker acknowledgement. Already-expired work is
   recorded as `expired` without retaining protected bytes.
2. Claim locks the job, checks expiry again, changes it to `sending`, assigns a bounded lease, and
   inserts attempt 1 as `started` atomically.
3. Completion locks the same lease, completes the attempt and job, and erases ciphertext/key
   references atomically.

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

## Failure behavior and DIS-148 boundary

DIS-115 deliberately makes one attempt and configures no listener retry:

- malformed events are rejected before persistence;
- invalid or unauthenticated protected content records `permanent_failure`;
- an SMTP exception records `unknown`, because acceptance may have occurred before the client
  observed the failure;
- failed work is dead-lettered for inspection; and
- terminal protected material is erased.

A crash after SMTP acceptance but before database completion leaves a `sending` job and
`started` attempt. Retrying it might send a duplicate; never retrying it might lose an email.
DIS-148 owns abandoned-lease recovery, transient/permanent SMTP classification, bounded backoff,
duplicate handling, and documenting that unavoidable ambiguity. This slice does not claim
exactly-once email.

## Alternatives rejected

- Plain recipient/token fields in RabbitMQ or PostgreSQL: exposes bearer and personal data beyond
  the process that needs it.
- Let Notifications validate sessions or reset-token state: crosses the Users ownership boundary
  and cannot replace authoritative token consumption.
- Let Users render the full email: couples identity logic to notification presentation and client
  link configuration.
- Hold a database transaction open during SMTP: consumes scarce database resources and extends
  locks across an unreliable network call.
- Add retries now: duplicates DIS-148 and hides the send/confirmation ambiguity behind premature
  policy.
- Put the bearer token in a query string: increases exposure in ordinary server and analytics
  logs compared with a client-handled fragment.

## Code walkthrough

- [`RecoveryEmailConsumer`](../../src/main/kotlin/org/discordia/notifications/messaging/RecoveryEmailConsumer.kt)
  validates the untrusted event boundary and maps permanent work to broker rejection.
- [`RecoveryEmailService`](../../src/main/kotlin/org/discordia/notifications/application/RecoveryEmailService.kt)
  shows the business sequence: accept, claim, open, recheck expiry, send, complete.
- [`PostgresRecoveryEmailStore`](../../src/main/kotlin/org/discordia/notifications/persistence/PostgresRecoveryEmailStore.kt)
  makes each transaction and lease check explicit.
- [`AesGcmRecoveryEnvelopeOpener`](../../src/main/kotlin/org/discordia/notifications/integration/AesGcmRecoveryEnvelopeOpener.kt)
  implements the cross-language encryption/AAD contract.
- [`SmtpRecoveryEmailSender`](../../src/main/kotlin/org/discordia/notifications/integration/SmtpRecoveryEmailSender.kt)
  owns the plain-text SMTP message and stable identity.
- [`RecoveryEmailWorkflowIntegrationTests`](../../src/test/kotlin/org/discordia/notifications/RecoveryEmailWorkflowIntegrationTests.kt)
  proves the actual RabbitMQ, PostgreSQL, AES-GCM, and SMTP composition.

## Consequences

- No schema migration or new library is required.
- Runtime configuration and the DIS-147 producer contract are coordinated changes.
- Plaintext delivery material is not persisted, but ciphertext must remain available until a job
  becomes terminal or later retry policy no longer needs it.
- The feature remains intentionally incomplete until DIS-148 hardening and DIS-114 integrated
  wiring are delivered.
