> English translation of [`0024-web-channel-permissions.md`](0024-web-channel-permissions.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Web channel permission editing

Status: accepted.

## Context

Administrators need to set per-channel exceptions for a role: inherit the normal
rule, allow, or deny. Servers owns effective permissions, and the
[Shared decision](0032-channel-role-overrides-client-en.md) owns the editor's save and
recovery semantics, so Web has to decide where the editor lives and how a draft,
its confirmation and an uncertain save survive the administration UI. Navigation
reports a capability to manage permissions, but that capability or the logical
login can change while a draft is open.

## Decision and reason

Put the editor in Administration → Channels, alongside channel organization.
Offer a channel and role picker using UUIDs, explicit role paging and native radio
choices for inheritance, allow and deny. A global role checkbox editor cannot
represent this local three-state exception. Servers owns effective permissions.

Use Shared's existing adapter and editor. Keep it mounted when administration
closes or another section opens. Unmounting on close could forget an uncertain
save and make an unsafe retry look like a new edit. Dirty/recovery state blocks
switching the selected pair until discard or read/adoption resolves it.

Separate local discard, inheritance reset and confirmed save. Canceling a review
sends nothing; resetting saved rules needs an ordinary versioned save. Use an
inline confirmation rather than a second modal: the selected rules remain visible
and ordinary keyboard navigation reaches confirmation and cancellation.

A positive navigation capability offers the editor, never authority to save.
Retire protected state when that capability or logical login changes. Token
renewal preserves the same login's draft. Backend denial still removes the form
when navigation has not yet caught up.

## Consequences

Conflicts and lost responses require a fresh read and explicit adoption before
another save. A successful save and failed navigation refresh remain distinct.
Only currently visible channels can be selected. Android presentation is separate.
No new dependency, contract, environment variable or migration is introduced.

The [Shared decision](0032-channel-role-overrides-client-en.md) owns save/recovery
semantics; the [guide](../channel-role-overrides.md) explains the controls.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — a global role checkbox editor.** It cannot represent the local
  three-state exception (inherit, allow, deny).
- **Recorded — unmounting the editor when administration closes.** It could forget an
  uncertain save and make an unsafe retry look like a new edit.
- **Recorded — a second modal for confirmation.** The inline confirmation keeps the
  selected rules visible and reachable by ordinary keyboard navigation.
- **Recorded — treating the navigation capability as authority to save.** It only
  offers the editor; Servers owns effective permissions and a backend denial still
  removes the form.
- **Recorded — switching the selected pair while a draft or recovery is unresolved.**
  The state blocks it until discard or read/adoption.
- **Comparable — a Web-specific adapter or editor state.** Web uses Shared's existing
  adapter and editor, whose save and recovery semantics
  [ADR 0032](0032-channel-role-overrides-client-en.md) records.
