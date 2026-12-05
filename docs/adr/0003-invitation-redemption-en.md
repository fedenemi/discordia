> English translation of [`0003-invitation-redemption.md`](0003-invitation-redemption.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Invitation redemption and membership events

Status: accepted. Servers owns joining; the client landing screen remains separate.

## Context

An invitation link from the [invitation decisions](0001-server-invitations-en.md)
must eventually become a membership. Redemption competes with revocation,
expiry, use limits, and bans, so validity has to be decided on current state in
a fixed lock order. The bearer is a secret and must not help anyone discover a
server, even when it is invalid. Clients may retry a join, and Notifications
must learn about the new membership without the join depending on RabbitMQ
being available.

## Decision

`POST /api/v1/servers/invitations/redeem` accepts the invitation bearer in the
authenticated request body. Gateway verifies the current Users login session and
supplies the user identity. Servers validates the canonical bearer, looks up its
hash, then locks **server before invitation**. It checks current invitation validity
and the active server ban after locking. An invalid, exhausted, expired, revoked,
unknown, malformed, or banned attempt gets the same `404 Invitation unavailable`.
The bearer, lookup hash, and server identity are absent from errors.

An existing member gets the current membership ID with `200`, without consuming a
use or emitting a change event. The invitation must still be active, and a ban
still denies the request. A new join gets `201`; Servers assigns its current
default role and increments the invitation use count. All membership, role, use
count, server `access_version`, and `servers.membership_changed.v1` outbox intent
commit in one transaction. Malformed request bodies also use the safe error so
framework validation cannot echo a bearer. The response exposes only server ID, membership ID,
and whether this call joined.

The response does not wait for Notifications. Servers is immediately authoritative
for membership and channel access. Its existing outbox worker publishes the
committed membership event to RabbitMQ with a stable event ID, and Notifications'
existing durable consumer applies the versioned read scope. Broker downtime leaves
the outbox row pending; a crash around publication may resend it. A configured
broker must still be reachable when the Servers process starts. Consumers must
deduplicate or reject stale versions. Multiple Servers instances share PostgreSQL
locks and claim outbox rows with `SKIP LOCKED`.

## Why these choices

- Checking the bearer before the server lock is necessary to find its server;
  checking it again after both locks prevents stale expiry, revocation, and use
  decisions. The common order also makes the final use single winner.
- Ban state is checked before existing membership so a retained or concurrently
  changing row cannot bypass moderation. Ban writers must take the same server
  lock. A join ordered before a revocation may remain a member; a join ordered
  after committed revocation fails.
- Returning an existing membership without spending a use makes retries safe
  while a link remains active. Requiring a valid link prevents an exhausted or
  revoked bearer from becoming a way to discover a server.
- RabbitMQ is for eventual downstream notification state, not the immediate join
  decision. A synchronous broker dependency could reject a valid join during an
  outage or acknowledge an event before the database transaction commits.

There is no schema migration or new dependency. The current membership uniqueness,
default-role FK, active-ban index, access version, and outbox support this flow.
The client `/invite` route must capture and clear the fragment, handle login, and
submit the bearer in the body; that client behavior is not implemented here.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — making the join depend on RabbitMQ.** A synchronous broker
  dependency could reject a valid join during an outage, or acknowledge an event
  before the database transaction commits. The broker carries eventual
  downstream state, not the join decision ("Why these choices").
- **Recorded — waiting for Notifications before answering.** Servers is
  immediately authoritative for membership and channel access; the committed
  outbox row reaches Notifications later ("Decision").
- **Recorded — answering an existing member without requiring a valid link, or
  spending a use on the repeat.** Returning the current membership without
  spending a use keeps retries safe. Still requiring an active link stops an
  exhausted or revoked bearer from becoming a way to discover a server.
- **Recorded — checking existing membership before the ban.** A retained or
  concurrently changing membership row could then bypass moderation, so the ban
  is checked first and ban writers take the same server lock.
- **Recorded — validating the bearer only before taking the locks.** The first
  check is needed to find the server; repeating it after both locks prevents
  decisions on stale expiry, revocation or use counts, and the common lock order
  gives the last use a single winner.
- **Comparable — a distinct error for each failure cause (expired, revoked,
  exhausted, banned).** The decision returns the same `404 Invitation
  unavailable` for all of them and keeps the bearer, its hash and the server
  identity out of errors; the record's stated concern is that a bearer must not
  reveal a server.

## Consequences

- Every failed attempt returns the same `404 Invitation unavailable`, so a
  client cannot tell an expired link from a revoked, exhausted, or banned one.
- A retry by an existing member returns `200` with the current membership and
  spends no use, but only while the link is still active.
- Notifications' read scope follows the join eventually. Broker downtime leaves
  the outbox row pending, and a crash around publication may resend it, so
  consumers must deduplicate or reject stale versions.
- A configured broker must be reachable when the Servers process starts.
- No schema migration or dependency is added. The client `/invite` route that
  captures the fragment and submits the bearer is not implemented here.
