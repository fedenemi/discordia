> English translation of [`0013-voice-presence-navigation.md`](0013-voice-presence-navigation.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0013: Voice presence belongs to visible server navigation

- Status: Accepted
- Date: 2026-10-03

## Context

Server navigation should show who is in each voice channel without the viewer
joining the call or using the microphone. Communications publishes complete
`voice_presence` replacements in which each connection has a temporary
`participant_id`, while names and avatars belong to Users and are looked up by
stable `user_id`. The published watch limit caps how many voice channels one watch
covers, and presence must be cleared or refreshed when login, access, navigation or
connectivity changes. Existing chat, call and unread sockets each have their own
lifetimes.

## Decision

Web and Android share one observer adapter and state hook. Each visible server
navigation owns a separate authenticated `/ws` socket; it never joins voice or
uses microphone/WebRTC APIs. Reuse each platform's existing Gateway constructor
and HTTP session lifecycle. Access-token renewal keeps the login identity;
changing that identity disposes the watch and its pending requests.

Consume Communications' complete `voice_presence` replacements. Resolve Users
profile summaries by `user_id` in deduplicated batches of at most 50, while retaining each
`participant_id` as a distinct connection. Missing profiles get a neutral label;
profile lookup failures retain anonymous participants with separate retry feedback.
Identical roster renewals do not repeat HTTP lookups. Summaries live only in this
watch; new roster accounts resolve unchecked IDs, and unused identities are removed.
Manual retry and reconnection read current metadata again. Web also refreshes
profiles on focus, channel re-entry and own-profile save through the metadata-only
watch handle, retaining the existing socket. See the [freshness contract](../voice-presence.md#profile-summaries-and-web-freshness).

Cancel name reads on roster replacement or withdrawal and fence late completions
by attempt and roster. Clear presence on disconnect, withdrawn access, logout,
navigation or channel removal. Reconnect with fresh watches and bounded backoff;
there is no polling or replay cursor. Android additionally suspends observation
on route blur and backgrounding, then watches again on foreground focus.

Group voice channels into navigable pages of 50 to respect the published watch
limit. Text channels remain available on every page. An initial empty roster is
the currently known state, not proof of globally complete distributed discovery.

## Alternative and consequences

Reusing the call client would request a microphone merely to display navigation.
Multiplexing all features into one socket would require changing existing chat,
call and unread lifetimes. A dedicated observer is smaller for this contract,
at the cost of another socket while server navigation is visible.

Joining by name would conflate mutable, non-unique labels; joining by participant
ID would request profiles for temporary connections. Stable user IDs resolve
names correctly without copying profile ownership into presence.

The Communications observer/media wire contracts, dependencies, configuration
and migrations are unchanged.
Users adds a nullable `avatar` to its existing lookup; name-only clients remain
compatible and Android presentation remains unchanged.
Rolling back the client removes these lists; existing chat and voice remain usable.
Backend permission and distribution choices remain in
[Communications ADR 0004](../../../discordia-communications/docs/adr/0004-authorized-voice-observers-en.md)
and [Users ADR 0009](../../../discordia-users/docs/adr/0009-authenticated-profile-name-lookup-en.md).
