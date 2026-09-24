# ADR 0002: Channel deletion confirmation on Mobile

## Decision

Mobile shows deletion only when the current Servers navigation response includes
`can_delete_channels`. It opens a React Native `Modal` with a text field for the
exact channel name. Android's system alert cannot collect that field. The shared
hook sends one confirmed DELETE through the Gateway; Servers remains the authority
for permission and name matching.

On the matching success response, Mobile removes the channel from its visible
server navigation and reloads it. The server detail remains open because deletion is initiated there. The
integrated text-channel route separately reads server navigation and offers a
return when the channel is missing; it does not prove live revocation of an
already open fixture conversation. If the result is uncertain, the dialog offers a navigation
refresh and does not automatically repeat DELETE. A new login remounts the screen
so an old confirmation or response cannot affect another session.

## Consequences

The native dialog must support Android Back, cancellation, progress, and errors.
The success message says cleanup is in progress: Servers has fenced the channel,
while Communications and Notifications purge their own data asynchronously.
The permission flag is a presentation hint, never client-side authorization.
