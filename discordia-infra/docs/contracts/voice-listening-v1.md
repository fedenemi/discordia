# Voice listening and microphone capability v1

Servers owns channel grants and temporary membership moderation. Communications
owns admission, signaling and transient microphone declarations; Web and Android
own capture and peer media. No backend transports or filters audio.

## Decision contract

The existing authenticated `POST /internal/v1/channel-access-decisions` accepts
the internal-only `voice_participation` permission. It is not a stored role grant.
It requires an active server, current membership, a matching voice channel,
`view_channels` plus `connect_voice` (or the existing owner/admin shortcut), and
no active temporary membership mute. Success retains the existing scoped,
versioned response; every missing/denied case retains `404 {"allowed":false}`.
Ordinary `connect_voice` and `speak` keep their existing meanings.

Communications uses participation for join, signaling and retention. It separately
queries `speak` for transmission capability and publishes `can_speak` in each
participant snapshot. A role without speak is retained with `muted: true`.
Unmute is rejected as `invalid_voice_command`, without evicting the listener.
Mute moderation, lost connection grants, membership or session access still remove
participation. Events invalidate decisions; maintenance also reads current authority.
These query snapshots are not authorization leases or an atomic cross-call grant.

## Client lifecycle

Clients authenticate and await admission before requesting recording permission or
capture. Listeners negotiate an audio transceiver without a local track. A current
`can_speak: false` disables and stops outgoing capture immediately when observed,
including capture/permission results completing later. Incoming audio and peer
connections remain. Restoration keeps local mute and never starts capture; a fresh
explicit unmute can capture and replace the existing audio sender track.
The normal socket/session, deletion, suspension and departure cleanup still applies.

This implements compliant-client controls, not protection against malicious peers
sending media over established peer-to-peer connections. Signaling authorization
cannot revoke audio packets already exchanged directly between clients.

## Deployment and rollback

Deploy Servers first. Older Servers reject the new request and fail closed.
Replace all Communications instances together because old strict broker parsers
reject the new participant field. Then deploy Web and rebuild Android. Updated
clients tolerate omitted can_speak only for older Communications, which still
requires speak for admission; mixed backend versions are unsupported. A provider
rollback requires withdrawing the new Communications consumer first. A new client
declares strict boolean `supports_listen_only=true` in `voice_join`.
Omission defaults to false. Older clients retain speak-required admission and are
evicted on speech loss, because they cannot enforce capability updates. This flag
is protocol support, not permission: Servers still decides every grant. New clients
fail closed against older Communications until its strict command parser is upgraded.
There are no new dependencies, environment variables, database fields or migrations.

## Verification boundary

Provider tests cover current grants, moderation and revocation against PostgreSQL.
Room and client tests cover listening, microphone declarations, capability changes,
late capture and lifecycle cleanup. Automated tracks/signals are not proof of real
speaker output. Physical Web/Android audio acceptance remains a separate user check.
