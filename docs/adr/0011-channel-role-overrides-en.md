> English translation of [`0011-channel-role-overrides.md`](0011-channel-role-overrides.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Channel role overrides

Status: accepted and implemented.

## Context

Role grants apply to the whole server, but a community also needs exceptions
that restrict or allow a role in one channel only. A member often holds several
roles, so conflicting channel rules need a predictable winner. Changing such
rules is itself delegation: a limited role manager must not use them to gain or
hand out power. When a rule removes access, members with open channel
resources on any Communications process must lose them too.

## Decision and reason

- Keep server role grants and channel exceptions separate. A local restriction
  must not silently change every other channel.
- Use inherit/allow/deny with role-hierarchy precedence. The strongest assigned
  role with an explicit decision wins; an absent rule inherits to the next lower
  role, and the server grant union is the fallback only when no role decides.
  Position zero is evaluated after positive roles. This makes the configured
  server hierarchy resolve both restrictive and permissive conflicts predictably.
- Keep owner/admin bypass and existing membership, mute and channel-kind rules.
  Channel exceptions cannot manufacture server-wide administrator authority.
- Preserve the role-manager delegation ceiling, including removal of denies.
  An apparently restrictive configuration can become a grant when cleared.
  Reordering checks every crossed role because changing precedence can have the
  same effect as changing a rule.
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

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — expressing a channel exception by editing the role's server
  grants.** A local restriction would then silently change every other channel.
- **Recorded — sharing the channel's metadata revision.** Unrelated renames
  would conflict with permission edits.
- **Recorded — resetting the permission revision when the last rule is
  deleted.** An old form could then overwrite a later configuration.
- **Recorded — a shared work queue for the change notice.** Every Communications
  process owns different sockets, so a competing queue would miss some
  recipients.
- **Recorded — refreshing navigation only.** An old subscription could still
  receive protected content, so text delivery rechecks access too.
- **Recorded — a new service, broker, environment variable or dependency.**
  None is needed; the server lock, access version and transactional outbox are
  reused.
- **Comparable — rules attached to individual members.** Each stored rule is
  keyed by channel, role and permission (`ChannelRoleOverride` in
  [`models.py`](../../app/modules/community/models.py)), and precedence comes
  from the role hierarchy. A member-level rule has no position in that
  hierarchy, so it would need a second precedence rule and a second delegation
  check.
- **Comparable — a flat "deny always wins" or "allow always wins" union.** The
  decision resolves both restrictive and permissive conflicts by the configured
  hierarchy; a flat rule would ignore the order that role managers administer.

## Consequences

- Effective channel access now depends on role order as well as grants, so
  reordering roles is checked like a rule change for every crossed role.
- Clearing a restrictive rule can act as a grant, so removing a deny is also
  subject to the role-manager delegation ceiling.
- Channel exceptions never create server-wide administrator authority, and
  owner/admin bypass, membership, mute and channel-kind rules still apply.
- Change notices can lag; fresh Servers decisions remain the authority, and text
  delivery must recheck access rather than rely on refreshed navigation.
- Servers adds one migration and no new service, broker, environment variable or
  dependency; rollback must never silently drop active restrictions.
