> English translation of [`0015-own-microphone-control.md`](0015-own-microphone-control.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0015: Keep local audio choices separate from their announcement

## Context

A participant controls two local audio choices: muting their outgoing microphone
and deafening, which silences everyone they hear. Both must take effect locally at
once, and other participants should see them on cards, previews and sidebar rows.
The announcement travels through the existing `voice_set_microphone` command and
ACK, which can fail, time out or be overtaken by a newer choice. The server rejects
a deafened-but-unmuted declaration, `can_speak=false` must keep forbidding unmute,
and older services and clients only understand mute.

## Decision

Shared owns one absolute pair: `muted` (outgoing microphone) and `deafened`
(silence everyone). Web applies it to capture and playback immediately, then
announces it using the existing `voice_set_microphone` command and ACK. Enabling
deafening also mutes; clearing it restores playback but leaves mute; a permitted
explicit unmute clears both. The server rejects deafened/unmuted declarations.

Reuse `VoiceMicrophone`'s one pending request, ten-second deadline, and retry.
Match request, participant, user, channel and both values before accepting an ACK.
Keep the newest local pair while awaiting the earlier command; after its ACK,
error or timeout, announce that newer pair. Failed announcements never enable
capture or playback. A missing `deafened` in older responses means false and can
never confirm a true declaration. Shared omits false in mute-only commands to
an older service; Web's explicit join pair requires the upgraded backend.

A listener can silence playback without owning a microphone track. Current
`can_speak=false` still forbids unmute; permission restoration never starts
capture. A pending capture result cannot apply an unmute superseded by silence.
Speech capability updates do not falsely acknowledge a pending silence command.

The Web call owner survives channel/server navigation. Explicit departure or
replacement retires pending work and resets deafening. Retrying the same failed
call retains its local choice and declares it on a fresh participant; old callbacks
cannot restore the old one. Logout/workspace teardown releases media and state.
Android retains its existing mute-only controls and lifecycle.

Remote cards, pre-join previews and sidebar rows consume the existing validated
roster: headset when deafened, otherwise mic when muted, otherwise neither.
No extra watch, profile lookup or media permission is needed for observation.
The local participant uses immediate choices while announcement is pending.

## Alternatives and consequences

Two independent commands could expose an inconsistent pair. A separate React
playback flag would leave acknowledgement and lifecycle rules split between owners.
One existing controller keeps those rules visible without another protocol.
Waiting for an ACK would keep transmitting after the person requested silence;
rolling back on failure could enable audio against their choice. The tradeoff is
that other people can briefly see stale state. Retry reports this uncertainty.

The badge is a declaration, not proof of physical silence. Communications handles
identity/access and relays rosters; media stays peer-to-peer. ACK means local server
acceptance, not delivery to every peer. Existing sequenced snapshots repair loss.

Deploy both compatible Communications instances before this Web build. Before
backend rollback, withdraw new Web declarations, including old open tabs; drain and
replace both instances together. Old mute-only clients remain supported. No new
dependency, environment variable or migration is introduced.

See [the maintained flow and verification](../voice-microphone.md) and the
[backend decision](../../../discordia-communications/docs/adr/0005-own-microphone-state-en.md).
