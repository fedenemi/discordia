# Channel role overrides

Status: accepted and implemented.

## Decision and reason

- Keep server role grants and channel exceptions separate. A local restriction
  must not silently change every other channel.
- Use inherit/allow/deny, with explicit deny winning across assigned roles. The
  alternative is allow-wins; deny-wins makes a deliberate restriction predictable.
  One restrictive role can therefore outweigh another permissive role.
- Keep owner/admin bypass and existing membership, mute and channel-kind rules.
  Channel exceptions cannot manufacture server-wide administrator authority.
- Preserve the role-manager delegation ceiling, including removal of denies.
  An apparently restrictive configuration can become a grant when cleared.
- Give channel permissions their own persistent edit revision. Sharing metadata
  revisions would make unrelated renames conflict; resetting on deletion would
  let an old form overwrite a later configuration.
- Reuse the server lock, access version and transactional outbox. They keep
  authorization, concurrent edits and the saved notification consistent.
- Reuse RabbitMQ's per-instance notices and fresh Servers decisions. Every
  Communications process owns different sockets; a shared work queue would miss
  some recipients. A notice is not permission authority and delivery can lag.
- Remove channel resources when access is lost, while keeping the login usable.
  Text delivery must recheck access too; refreshing navigation alone would leave
  an old subscription able to receive protected content.

The exact [HTTP and policy contract](../contracts/channel-role-overrides-v1.md)
defines the six channel capabilities, delegation checks, revisions and rollout.
No new service, broker, environment variable or dependency is needed. Servers
adds one migration; rollback must never silently drop active restrictions.
