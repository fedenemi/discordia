> English translation of [`0004-authorized-voice-observers.md`](0004-authorized-voice-observers.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0004: Authorized voice observers

- Status: Accepted
- Date: 2026-10-03

## Context

People outside a voice room need to see who is in it without joining the room or
gaining media access. [ADR 0003](0003-transient-voice-rooms-en.md) already keeps
transient room rosters across Communications processes, and their discovery is
eventual. Seeing a channel is governed by Servers' `view_channels` permission,
which is separate from `connect_voice`. Names belong to Users, so a presence view
must not become another owner of profile data.

## Decision

Reuse `/ws` and the existing transient voice rooms. A socket can watch up to 50
voice channels with `voice_watch` / `voice_unwatch` independently of joining one
room. Servers must grant `view_channels` and confirm the requested server and
voice kind; watching never grants `connect_voice` or creates a participant.

Send a complete `voice_presence` roster when watching and on subsequent room
changes. Each event replaces that channel's previous list, including an empty
list after the last departure. Recheck visibility before every observer delivery
and during existing maintenance. Lost visibility withdraws the watch; logout,
membership loss, channel deletion, disconnect and broker failure clean it up.

Observers share the room's RabbitMQ binding and remote roster discovery. Keep a
room alive while either participants or observers remain. Observer sockets never
receive SDP/ICE. Return only participant/user IDs; Users resolves current names.

## Alternative and consequences

Separate presence storage or a new service would duplicate the roster owner.
Client polling would add repeated requests without repairing distributed
ordering. Full replacements tolerate duplicate snapshots more simply than
join/leave deltas. Discovery remains eventual: an initial empty list is not proof
that every remote instance has answered. Existing leases repair lost departures.

No client polling, history, migration, dependency or environment variable is added.
The per-socket watch limit bounds subscriptions, not global distributed room size.
Periodic Servers revalidation is still needed because role changes have no event
contract; provider failure withdraws observation without ending the login session.
