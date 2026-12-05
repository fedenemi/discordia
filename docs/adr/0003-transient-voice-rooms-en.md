> English translation of [`0003-transient-voice-rooms.md`](0003-transient-voice-rooms.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0003: Transient voice rooms

## Context

Voice channels need rooms whose participants can find each other and exchange
WebRTC signals; media itself travels peer-to-peer under
[ADR 0001](0001-peer-to-peer-webrtc-en.md), where seven is the intended group size.
Communications runs as more than one process, and each socket is held by only
one of them. Admission depends on Servers' `connect_voice` decision, which can
change or become unavailable while someone is in a room. Room membership is
short-lived, and peers must be told apart without exposing the private login
session ID.

## Decision

Reuse the authenticated `/ws` connection, Servers' `connect_voice` decision, and
RabbitMQ. Voice uses `voice.<channel>` routes separate from text and does not
store room history in MongoDB. Each socket occupies one room; tabs and devices
are independent participants. A new join receives a temporary participant ID,
never the private login session ID. Rejoining the current room keeps that ID;
switching rooms replaces it and invalidates old signals. Authorize the
destination before leaving the current room.

Each process announces its local room roster when someone joins or leaves,
including a switch, disconnect, or access revocation. It also announces the
roster every five seconds. A join asks other processes for their rosters. A
remote roster expires after fifteen seconds without an update; sequence numbers
reject older snapshots. `voice_joined` confirms local admission, not complete
discovery of every participant. Check permission on join, on signaling, and
periodically. If Servers cannot answer, withdraw voice admission without ending
the login session. Logout uses the existing session revocation consumer.

## Reason

A local dictionary cannot find sockets held by another process. Shared storage
or a room leader would add coordination to these small calls. Transient rosters
reuse RabbitMQ. The text connection manager cannot serve this purpose directly:
it requires persisted sequences and history replay.

## Consequences

The next roster repairs a lost presence update. Lost signals are never replayed;
clients must rejoin and negotiate again. A transport failure withdraws local
admission. Other processes remove a dead process's participants only after the
lease expires and their next maintenance pass. Permission checks are sequential
and have timeouts, so they can delay that pass.

Clients must close WebRTC connections when participation ends. The backend
neither carries nor directly terminates peer-to-peer audio. We do not reserve
seven places across processes; seven remains the intended group size in ADR 0001.
Outside observers now reuse these rosters under [ADR 0004](0004-authorized-voice-observers-en.md).
Microphone declarations now use the existing snapshots under
[ADR 0005](0005-own-microphone-state-en.md); client audio control remains separate. No new
dependencies, migrations, or secrets are required.

The [voice protocol](../voice-protocol.md) defines commands, errors, and limits.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — a local dictionary of participants per process.** It cannot find
  sockets held by another process ("Reason").
- **Recorded — shared storage for rosters, or a room leader.** Either adds
  coordination to small calls; transient rosters reuse RabbitMQ ("Reason").
- **Recorded — reusing the text connection manager.** It requires persisted
  sequences and history replay, which voice does not have ("Reason").
- **Recorded — storing room history in MongoDB or replaying lost signals.** Room
  state is transient; the next roster repairs a lost presence update and clients
  rejoin and negotiate again after a lost signal.
- **Recorded — the login session ID as the peer identifier.** A join receives a
  temporary participant ID and never the private session ID.
- **Recorded — reserving seven places across processes.** Places are not
  reserved; seven remains the intended group size of
  [ADR 0001](0001-peer-to-peer-webrtc-en.md), which records that no code enforces
  it.
- **Comparable — a media server that holds the room state.**
  [ADR 0001](0001-peer-to-peer-webrtc-en.md) rejects LiveKit and a self-hosted SFU,
  so room membership has to be coordinated by Communications itself.

Source has moved since this record was written, without changing the decision:
the five-second maintenance pass no longer asks Servers about permissions.
Permission changes now arrive as `servers.permissions_changed.v1` and every
join and signal still checks current access
([voice protocol](../voice-protocol.md#cross-instance-lifecycle)).
