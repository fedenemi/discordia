> English translation of [`0001-server-invitations.md`](0001-server-invitations.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Server invitations: decisions and request flow

Status: accepted. Servers owns these rules; Users and Gateway supply current identity.

## Context

Members need a shareable link that lets someone else attempt to join a server.
Such a link is a bearer capability: whoever holds it can try to join, so it must
resist guessing, must not be recoverable from storage, and must stop working
when it expires, runs out of uses, or is revoked. A valid login session only
identifies the caller; it says nothing about who may create, list, or revoke a
server's invitations. Revocation and redemption can race, so both need a
defined order against the same current database state.

## Decision

Servers owns invitations and decides every request from its own membership and
role data, never from login state alone. The owner and members with
`administrator` manage every invitation of a server; members with
`create_invites` create invitations and manage their own. An invitation is a
random 32-byte bearer, returned once in the URL fragment and stored only as a
SHA-256 hash. The sections below give the details.

## Authentication is not permission

Gateway verifies the access JWT and asks Users whether its login session is still
valid. Servers checks the Gateway ingress credential before trusting its user header.
Then Servers reads membership and role grants from its own database. Neither global
staff status nor a user ID in a client payload grants invitation authority.

A **login session** is a Users record lasting up to seven days. A **database session**
is a short-lived transaction resource for one operation. An **invitation** is a
shareable capability to attempt a join; it does not log anyone in.

See the Users [authentication](../../../discordia-users/docs/adr/0001-authentication-and-session-identity-en.md)
and [session lifecycle](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-en.md)
decisions for signing keys, refresh rotation, storage, and immediate logout checks.

## Permission policy

| Current caller | Create | List and revoke |
| --- | --- | --- |
| Server owner or member with `administrator` | Yes | All invitations in that server |
| Member with `create_invites` | Yes | Their own invitations |
| Anyone else | No | No |

The default Member role already grants `create_invites`. Ownership follows the
current owner membership, not the original creator. We avoid inventing a new
`manage_invites` permission and prevent ordinary members from revoking each other's
links. Every request rechecks authority; a creator who leaves loses management access.
Existing invitations remain usable until their own expiry, exhaustion, or revocation;
logout or the creator's departure does not itself revoke them.

## Link and storage choices

- Generate 32 cryptographically random bytes; encode them as 43 Base64URL characters.
- Store only SHA-256 of the **decoded bytes**, protected by the existing unique constraint.
  Random tokens resist guessing; passwords need a slower hash because humans choose them.
- Return `INVITATIONS_LANDING_URL#token=<bearer>` once, after commit. No JWT is needed:
  expiry, use counts, and revocation require current database state anyway.
- Use configured HTTPS, never the request Host header. HTTP is allowed for loopback
  development or the exact `INVITATIONS_ALLOWED_LAN_IPV4` local testing opt-in.
  Infra discovers host ownership; Servers validates the exact host and forbids
  the opt-in in production. Credentials, queries, and existing fragments remain rejected.
- A fragment is not sent in the initial frontend HTTP request. It is still a secret:
  the future client must remove it from the address bar after capture, avoid analytics/logs,
  retain it only as needed through login, and submit redemption in a request body.
- Creation returns `Cache-Control: no-store`; lists expose metadata, never bearer/hash.
  A lost response cannot be replayed from a hash. Retrying creates another link; list
  and revoke the unused one. We accept that cost instead of storing recoverable secrets.

## Public API

All paths are below `/api/v1/servers/{server_id}/invitations` and require Gateway auth.

| Method | Input | Success |
| --- | --- | --- |
| POST | `{ "expires_at": null, "max_uses": null }`; both fields optional | 201 with `invitation` metadata and one-time `invite_url` |
| GET | `limit` 1–100, default 50; optional invitation UUID `cursor` | 200 with `invitations` and nullable `next_cursor` |
| DELETE `/{invitation_id}` | No body | 204, including an already-revoked accessible row |

Explicit expiry requires a timezone and must be later than the time checked after
locking. At the exact deadline the link is expired. A use limit is a strict integer
from 1 through 2,147,483,647. Null means unlimited; zero is invalid.

Active means `revoked_at` is null, expiry is absent or in the future, and uses remain.
Pagination orders by `(created_at, id)` using the existing index. The cursor's row may
be expired/revoked but must still be manageable by the caller. Pages are current reads,
not a frozen snapshot. Authorization is rechecked for each page; in-flight reads are
not retroactively cancelled. Invalid input is 422; inaccessible resources/permissions
share 404. Missing link configuration makes only POST return 503.

## Transaction walkthrough

```text
create: Gateway identity → lock server → check current authority
        → check expiry → generate secret → insert hash → commit → reveal link
revoke: Gateway identity → lock server → check current authority
        → lock invitation → set first revoked_at → commit → 204
```

The application service owns these steps and commit timing; its repository owns SQL.
The request dependency closes the database session and rolls back unfinished work.
Do not publish a link or acknowledge revocation before commit succeeds.

Redemption uses the same **server, then invitation** lock order, checks current
validity after locking, and commits use count plus membership together. A join ordered
first may succeed; revocation ordered first blocks the join. Revocation never removes
existing members. Future role, ownership, membership and ban writers must cooperate
with the server lock for mutation authorization to remain ordered.

RabbitMQ adds no value to this synchronous, single-database decision. A queue could
only delay revocation. Joining records a separate membership event for Notifications;
see the [redemption decision](0003-invitation-redemption-en.md).

## Verification and boundaries

The policy and real PostgreSQL tests cover permission changes, scope isolation,
expiry, limits, pagination, rollback, and both revocation/redemption orderings. The
older test-only redemption probe establishes lock ordering; the real join endpoint
and its ban, membership, and event tests are documented in the
[redemption decision](0003-invitation-redemption-en.md). Client landing screens remain
separate work.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — a signed JWT as the invitation link.** Expiry, use counts and
  revocation need current database state on every attempt, so a self-contained
  token adds nothing ("Link and storage choices").
- **Recorded — storing the bearer in a recoverable form so a lost creation
  response can be replayed.** Only the SHA-256 of the decoded bytes is stored. A
  retry creates another link, and the unused one is listed and revoked. The
  record accepts that cost instead of keeping recoverable secrets.
- **Recorded — a slow password hash for the token.** The token is 32 random
  bytes, which resists guessing; slower hashes exist for secrets that people
  choose.
- **Recorded — a new `manage_invites` permission.** Creation reuses
  `create_invites`. Listing and revoking are scoped by owner or `administrator`
  authority, or else to the caller's own links, so ordinary members cannot revoke
  each other's invitations ("Permission policy").
- **Recorded — building the link from the request `Host` header.** The link uses
  the configured `INVITATIONS_LANDING_URL`. HTTP is accepted only for loopback or
  the exact local-testing opt-in, which is forbidden in production.
- **Recorded — revoking through RabbitMQ.** Revocation is a synchronous decision
  in one database; a queue could only delay it ("Transaction walkthrough").
- **Comparable — carrying the bearer in the URL path or query string.** The
  record puts it in the fragment because a fragment is not sent in the initial
  frontend HTTP request, and it requires redemption in a request body with no
  analytics or log capture. A path or query value would reach the web origin on
  the first load.

## Consequences

- The bearer is revealed once, after commit. A lost creation response cannot be
  replayed; the caller creates another link and revokes the unused one.
- Invitations outlive logout and their creator's departure; only expiry,
  exhaustion, or revocation ends them. A creator who leaves loses management
  access because every request rechecks current authority.
- Revocation never removes members who already joined; a join ordered before the
  revocation may succeed.
- Future role, ownership, membership, and ban writers must take the same server
  lock for mutation authorization to stay ordered.
- Without link configuration only POST is unavailable (`503`); listing and
  revocation keep working. Client landing screens remain separate work.
