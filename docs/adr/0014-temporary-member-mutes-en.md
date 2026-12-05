> English translation of [`0014-temporary-member-mutes.md`](0014-temporary-member-mutes.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0014: Model temporary member mutes as current access restrictions

_Numbering note: this record was `0005-temporary-member-mutes.md` until 2026-12-04. It was renumbered because `0005-server-icon-creation.md` already used 0005; the content is unchanged._

## Context

Roles describe a member's durable community capabilities, but a temporary mute
must suppress message sending and voice transmission without rewriting those
grants. The restriction must expire even if no scheduler runs, survive broker
outages, remain retry-safe under concurrent moderator commands, and never follow
a user into a later membership incarnation.

Communications needs an invalidation signal for active connections, while Servers
must remain the permission authority. Admission to a voice channel and permission
to transmit audio are distinct decisions: listening can remain allowed while
speaking is temporarily restricted.

## Decision

Store each mute in `member_mutes` and attach it to the target's composite
`(server_id, membership_id)` identity. Membership deletion cascades the mute, so
a later rejoin receives a new identity and cannot inherit the restriction. Keep
the actor, request identity, optional reason, expiry, and revocation fields; do
not edit any role or role grant.

Serialize mute mutations with the existing server-first lock order. An exact
`(server, actor, request_id)` retry returns the retained result. While another
row is effective, a different creation conflicts. Revocation addresses one mute
ID and is idempotent for that retained row, so it cannot revoke a newer mute by
accident.

Resolve the restriction in the same PostgreSQL statement as current membership,
role grants, and channel kind. An unrevoked mute is effective only while
`expires_at > clock_timestamp()`. It denies `send_messages` on text channels and
`speak` on voice channels, including owner and administrator grant shortcuts.
It does not deny `view_channels`, `connect_voice`, or `add_reactions`.
A muted member may react when the independent reaction grant and visibility
requirements hold; reaction permission does not imply message-sending permission. Expiry therefore needs no
punctual cleanup job.

Applying and manually revoking a mute increment `Server.access_version` and add
`servers.permissions_changed.v1` to the outbox in the same transaction. The
event includes the target user and membership, `send_messages` and `speak`, the
restriction state, `effective_until`, actor, change time, and access version.
It is an invalidation notice: consumers tolerate duplicate stable event IDs and
requery Servers. `effective_until` lets a consumer schedule a fresh decision,
because natural expiry emits no punctual event. `access_version` describes a
committed change; it is not a permanent authorization lease.

## Consequences

- Current access decisions restore the underlying grants at the exact expiry
  boundary without a worker deleting or updating the row.
- Retained rows support retry and revocation audit until their membership is
  deleted. The partial lookup index covers unrevoked rows without embedding
  wall-clock time in an unsafe uniqueness predicate.
- Broker failure does not roll back accepted moderation. Delivery is at least
  once, and publication success does not prove that an active connection was
  revalidated.
- Servers can ship before DIS-217: older Communications versions ignore the new
  routing key. Active socket revalidation belongs to DIS-217, and client controls
  belong to DIS-218.
- Migration `0007_member_mutes` is additive and adds no dependency or environment
  variable. Deploy the migration and matching Servers image together because
  readiness requires the exact head, table, and index. Downgrade deletes mute
  history; after real use, prefer a forward fix.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — muting by editing or removing the member's roles or grants.** The
  restriction must suppress sending and speaking without rewriting durable
  grants ("Context"), so no role or role grant is edited and expiry restores the
  underlying grants without a write.
- **Recorded — a scheduler or cleanup job that ends mutes.** The restriction
  must expire even if no scheduler runs. The access query compares `expires_at`
  with `clock_timestamp()`, so expiry needs no punctual job.
- **Recorded — attaching the mute to the user ID.** A mute must never follow a
  user into a later membership incarnation. It is bound to
  `(server_id, membership_id)` and is deleted with that membership.
- **Recorded — a uniqueness rule that embeds the current time.** The partial
  index covers unrevoked rows without wall-clock time in a uniqueness predicate
  ("Consequences"); the single effective mute is decided under the server lock.
- **Recorded — a `servers.permissions_changed.v1` event at natural expiry.**
  Natural expiry emits no such event. `effective_until` lets a consumer schedule
  its own fresh decision, and `access_version` is not an authorization lease.
- **Comparable — keeping the mute state in Communications, which owns the
  sockets.** Servers must remain the permission authority and Communications
  receives only an invalidation signal ("Context"). The
  [engineering standards](../../../discordia-infra/docs/engineering-standards.md#security-and-errors)
  keep authorization in the service that owns the resource.

Source has moved since this record was written, without changing the decision:

- Servers now also writes a `server.member.mute_updated` live event for natural
  expiry when the mute is created, scheduled for the deadline and published by
  the existing outbox worker
  ([`live_events.py`](../../app/modules/community/live_events.py)). It is a
  client cue; access is still restored by the query above, and no
  `servers.permissions_changed.v1` event is emitted at expiry.
- Communications now binds `servers.permissions_changed.v1` on each instance's
  revocation queue (`app/integrations/rabbitmq.py` in `discordia-communications`),
  so the DIS-217 revalidation named in "Consequences" exists.
