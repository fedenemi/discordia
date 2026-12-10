> English translation of [`0025-private-call-clients.md`](0025-private-call-clients.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0025: Private calls belong to the signed-in client

## Context

Two people can call each other privately, outside any server voice channel, under
the Communications private-call contract. A person may be signed in on several tabs
and devices, and the backend reserves one live private call per user across them.
The call has to survive navigation and token renewal, coordinate with a server
voice call on the same client, and stop media on hang-up, transport loss or logout.
A reconnecting socket gets a new temporary endpoint, separate from the private
login-session ID, and commands whose outcome is uncertain cannot simply be repeated.

## Decision

Keep one Shared call owner and Gateway socket for each logical login, above
navigation. Refreshing an access token preserves it; logout or login replacement
retires it synchronously. A socket's temporary endpoint is separate from the
private login-session ID. Reconnect reads call state and never replays a start,
accept, SDP or ICE message or transfers ownership to the new endpoint.

Use the Communications [private-call contract](../../../discordia-communications/docs/private-calls.md).
The caller offers after acceptance; the callee answers. Shared orders SDP/ICE,
validates frames and applies state revisions. Web and Android own their actual
permission, capture, playback and cleanup adapters. Server room controllers keep
their real channel/server identity; do not disguise a private call as a room.

Incoming ringing requests no microphone. Explicit start/accept leaves this
running client's existing server call; joining server voice ends its private
call. Another browser tab/device keeps its independent local media policy.
The backend separately reserves one live private call per user across devices.
If the new call is refused, rejoining the previous room remains an explicit action.
Keep that local audio claim while acceptance is pending: a delayed ringing reply
does not undo consent or allow a server join to leave private capture running.

Create audio only after the consenting socket is selected. Show backend acceptance
separately from actual peer connection. Allow 30 seconds for permission/audio
connection; failure requires a fresh explicit call. Mute disables outgoing audio.
Hang-up, remote termination, transport loss and logout close tracks and peers
before waiting for network confirmation. Release capture that completes late.

Web retains calls across browsing and hidden tabs; page departure closes them.
Camera/screen use the existing independent video lanes after endpoint selection.
Android keeps a consented screen and audio in background, with camera stopped;
without that presentation its activity must stay visible. Lock always closes media.
Reuse native visibility to distinguish permission dialogs from true backgrounding;
older APKs conservatively stop on AppState loss. The existing screen-sharing foreground service is reused; no new service, push,
system call integration, recording or STUN/TURN provider is introduced.
An unexpired incoming ring may be answered after foreground re-admission;
an active call never transfers to the replacement endpoint.

## Why and consequences

A screen-owned call would disappear when visiting Profile or another DM. Reusing
the DM socket would couple calls to its visibility/recovery lifecycle; a separate
socket costs one extra handshake but keeps ownership inspectable. Shared negotiation
avoids different offer/ICE rules on Web and Android without importing native WebRTC
into the browser. The platforms already have the required WebRTC dependencies.

Ringing every socket lets the person choose a device; the backend selects the
winner. Local UI checks never replace DM/contact authorization. Uncertain commands
are reconciled by reads, not repeated. A signaling ACK proves publication, not
heard audio. Closing only the socket cannot stop established peer media.

Android background audio is limited to an explicit active screen presentation. Empty
ICE-server configuration matches existing server voice: restrictive networks may
need a later approved TURN setup. No new environment variables, native permissions,
dependencies or App migrations are required. Rebuilt APK and audible cross-device
acceptance remain separate from component tests and JavaScript exports.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — a call owned by a screen.** It would disappear when visiting Profile or
  another DM.
- **Recorded — reusing the DM socket.** It would couple calls to that socket's
  visibility and recovery lifecycle; a separate socket costs one extra handshake.
- **Recorded — negotiation written per platform.** It would allow different offer and
  ICE rules on Web and Android; Shared owns negotiation without importing native WebRTC
  into the browser.
- **Recorded — presenting a private call as a server room.** Server room controllers
  keep their real channel and server identity.
- **Recorded — replaying start, accept, SDP or ICE after reconnect, or transferring the
  call to the new endpoint.** Reconnect reads call state; uncertain commands are
  reconciled by reads, not repeated.
- **Recorded — ringing a single device.** Ringing every socket lets the person choose a
  device, and the backend selects the winner.
- **Recorded — requesting the microphone while ringing.** Incoming ringing requests
  none; audio is created only after the consenting socket is selected.
- **Recorded as not introduced — a new background service, push, system call
  integration, recording or a STUN/TURN provider.** The existing screen-sharing
  foreground service is reused. On ICE servers, current source has since moved to a
  public STUN default with a build-time override
  (`packages/shared/src/voice/iceServers.ts`).
