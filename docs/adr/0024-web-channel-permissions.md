# Web channel permission editing

Status: accepted.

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

The [Shared decision](0020-channel-role-overrides-client.md) owns save/recovery
semantics; the [guide](../channel-role-overrides.md) explains the controls.
