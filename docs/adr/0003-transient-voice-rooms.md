# ADR 0003: Transient voice rooms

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
Outside observers now reuse these rosters under [ADR 0004](0004-authorized-voice-observers.md).
Microphone declarations now use the existing snapshots under
[ADR 0005](0005-own-microphone-state.md); client audio control remains separate. No new
dependencies, migrations, or secrets are required.

The [voice protocol](../voice-protocol.md) defines commands, errors, and limits.
