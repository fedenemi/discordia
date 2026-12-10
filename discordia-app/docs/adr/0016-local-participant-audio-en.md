> English translation of [`0016-local-participant-audio.md`](0016-local-participant-audio.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0016: Local mute belongs to the receiving voice attempt

> **Status note (2026-12-04): not implemented in the current clients.** The
> feature was added in DIS-209 (commit `d0c06872`) and its code was removed when
> both UIs were rebuilt in DIS-395 (commit `1b433364`). On this date no source
> file under `apps/web/src`, `apps/mobile/src` or `packages/shared/src` contains
> `setParticipantMuted` or the **Silenciar para mí** control, so neither client
> offers a local participant mute. The 2026-12-03 requirements audit tracks the
> missing feature as WP-20. The decision is kept as history and is unchanged.

## Context

A participant may want to stop hearing one other participant without changing what
anyone else hears. Calls are peer-to-peer, so each remote participant arrives as
its own received WebRTC tracks, and native Android playback has no HTML audio
element to silence. Participants are identified by temporary participant IDs, so
the same account can appear in several tabs.

## Decision

Web and Android disable the selected participant's received audio tracks using
`enabled`, keeping its WebRTC connection open. Tracks arriving after the click
inherit that choice. Unmute enables those same tracks; it neither renegotiates
nor requests microphone permission. Outgoing microphone tracks are untouched.

Store the choice by temporary participant ID inside the current voice controller.
Forget it when that peer disappears or the call ends, including retry, navigation
and Android background cleanup. A new participation starts audible. Do not store
an account preference or send a mute command through Gateway.

## Reason and consequences

Muting the sender would affect everybody; closing the peer would require another
negotiation to hear them again. Receiver track control provides the same local
rule on Web and native Android, whose playback has no HTML audio element.

This is playback control, not moderation or a bandwidth optimization: packets can
still arrive. The declared microphone status and login session remain independent.
Stale peer callbacks cannot change a replacement's tracks. The UI excludes the
current participant by participant ID, so another tab of the same account remains
independently selectable.

No backend contract, dependency, environment variable or migration changes.
Unit tests cover isolation, late tracks, unmute and cleanup. Three browser
controllers passed synthetic audio isolation and restoration with actual WebRTC.
Native Android and cross-client listening still need device acceptance.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — muting the sender.** It would affect everybody.
- **Recorded — closing the peer connection.** Hearing that participant again would
  require another negotiation.
- **Recorded — control through an HTML audio element.** Native Android playback has
  none; disabling the received track gives the same local rule on both platforms.
- **Recorded — an account preference or a mute command through Gateway.** The decision
  excludes both: this is local playback control, not moderation, and no backend contract
  changes.
- **Recorded — keying the choice by account.** It is keyed by temporary participant ID,
  so another tab of the same account stays independently selectable.
