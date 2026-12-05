> English translation of [`0001-channel-deletion-ui.md`](0001-channel-deletion-ui.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0001: Channel deletion in Web navigation

## Context

Deleting a channel is destructive, and Servers decides who may do it (the owner, or
a member with `manage_channels` or `administrator`). The existing contract also
requires the person to confirm by typing the channel name (`confirm_channel_name`).
Web must decide whether to offer the action without copying that policy, while
membership or roles can change between reading navigation and sending DELETE.
Deletion completes in stages: Servers fences the channel and queues cleanup, and
Communications and Notifications purge their own data afterwards.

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
current Web has no channel route, so its fallback is the same server detail
with the removed channel absent.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — derive the permission from roles held by the client.** _Why_ rejects it:
  it would duplicate Servers' policy and could become stale. Servers computes
  `can_delete_channels` with the same rule DELETE applies.
- **Recorded — a plain browser confirmation.** It would not satisfy the existing
  name-confirmation contract (`confirm_channel_name`).
- **Recorded — automatically repeating a DELETE whose result is unknown.** It would
  confuse an accepted deletion with the `404` returned for an already fenced channel;
  Web offers a navigation refresh instead.
- **Comparable — keeping the channel visible until Communications and Notifications
  finish purging.** The acknowledgement only states that the channel is fenced and
  cleanup is queued, and this record defines no completion signal the client could
  wait for.
