# ADR 0016: Local mute belongs to the receiving voice attempt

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
