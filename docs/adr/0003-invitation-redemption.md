# Invitation redemption and membership events

Status: accepted. Servers owns joining; the client landing screen remains separate.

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
