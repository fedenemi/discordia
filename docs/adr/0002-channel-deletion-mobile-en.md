> English translation of [`0002-channel-deletion-mobile.md`](0002-channel-deletion-mobile.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0002: Channel deletion confirmation on Mobile

## Context

Mobile offers the same channel deletion as Web: the action depends on the Servers
navigation flag and is confirmed by typing the exact channel name. Android's
system alert cannot collect that text field. Mobile has no channel route, and a
deletion result can be uncertain when the network fails. As on Web, Servers
fences the channel while Communications and Notifications purge their own data
asynchronously.

## Decision

Mobile shows deletion only when the current Servers navigation response includes
`can_delete_channels`. It opens a React Native `Modal` with a text field for the
exact channel name. Android's system alert cannot collect that field. The shared
hook sends one confirmed DELETE through the Gateway; Servers remains the authority
for permission and name matching.

On the matching success response, Mobile removes the channel from its visible
server navigation and reloads it. The server detail remains open because Mobile
has no channel route. If the result is uncertain, the dialog offers a navigation
refresh and does not automatically repeat DELETE. A new login remounts the screen
so an old confirmation or response cannot affect another session.

## Consequences

The native dialog must support Android Back, cancellation, progress, and errors.
The success message says cleanup is in progress: Servers has fenced the channel,
while Communications and Notifications purge their own data asynchronously.
The permission flag is a presentation hint, never client-side authorization.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — Android's system alert.** It cannot collect the channel-name field the
  confirmation contract requires, so the dialog is a React Native `Modal`.
- **Recorded — client-side authorization from the flag.** The flag is a presentation
  hint; Servers remains the authority for permission and name matching.
  [ADR 0001](0001-channel-deletion-ui-en.md) records why the permission is not derived
  on the client.
- **Recorded — automatically repeating DELETE after an uncertain result.** The dialog
  offers a navigation refresh instead; ADR 0001 records that a retry would meet the
  `404` of an already fenced channel.
- **Comparable — a Mobile-specific deletion client.** One confirmed DELETE goes
  through the shared hook and Gateway. The repository rule in
  [AGENTS.md](../../AGENTS.md) keeps business rules in `packages/shared` and forbids
  duplicating them in a platform.
