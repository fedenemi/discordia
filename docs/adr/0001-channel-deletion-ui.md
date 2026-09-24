# ADR 0001: Channel deletion in Web navigation

## Decision

Servers includes `can_delete_channels` in the authenticated server navigation response.
It calculates the flag from the same owner, `manage_channels`, and `administrator`
rule used by DELETE. Web shows deletion only when the flag is true; Servers checks
permission again on DELETE because membership or roles may change after the read.

Web asks the person to type the channel name and sends it as
`confirm_channel_name`. It removes the channel from navigation when Servers returns
the matching deletion acknowledgement. That response means the channel is fenced
and cleanup is queued; it does not mean Communications and Notifications have
finished purging their data. Web does not automatically repeat a request whose
network result is unknown. It offers a navigation refresh instead.

The Web server view is keyed by login identity: refresh keeps the view, while a
new login discards any pending confirmation and its old response.

## Why

Deriving permission from client held roles would duplicate Servers' policy and
could become stale. A plain browser confirmation would not satisfy the existing
name confirmation contract. Automatic retries would also confuse an accepted
deletion with the `404` returned for an already fenced channel.

## Consequences

The navigation response gains a boolean and is marked `Cache-Control: no-store`.
Older responses leave the Web delete control hidden. The flag is only a
presentation hint; the DELETE endpoint remains the security boundary. The
deletion control lives in server detail, which remains open with the removed
channel absent. The integrated text-channel route reads fresh server navigation
and offers a return to the server when its channel is missing. This does not
claim live revocation handling for an already open fixture conversation.
