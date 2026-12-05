> English translation of [`0028-member-role-keyboard-focus.md`](0028-member-role-keyboard-focus.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Keyboard focus during member-role changes

> **Status note (DIS-395).** The client implementation this decision describes
> was replaced when both UIs were rebuilt; files and components named here no
> longer exist. The decision is kept as history. Current behavior is in the
> [Web](../../apps/web/docs/architecture-en.md) and
> [Android](../../apps/mobile/docs/architecture-en.md) documents.

Status: accepted.

## Context

In the inline Members directory, assigning or removing a role disables controls
while the change is pending; these disabled controls are the existing mutation
guards. A disabled button can lose browser focus, and removing a role deletes its
button entirely, so keyboard users can lose their place. Escape has competing
meanings: closing an open role picker, collapsing a member, or closing the retained
standalone modal.

## Decision

Keep the current inline Members directory. Before assigning or removing a role,
focus its stable **Roles del miembro** section. A disabled button can lose browser
focus, and a removed role can delete its button entirely. Escape collapses the
settled member and focuses their name; while the write or its follow-up read is
pending, it does neither. An open role picker consumes Escape first.

The retained standalone modal restores focus to its surface when a pending-state
transition leaves focus outside it or on a disabled control. Usable focus already
inside stays put. Escape closes only when settled and the entry restores focus.

## Why and consequences

Keeping disabled controls preserves the existing mutation guards. Replacing them
with `aria-disabled` alone would require rebuilding activation protection. A
stable focus target handles both disabled and removed buttons directly.

Inline content keeps ordinary Tab navigation; only the modal traps Tab/Shift+Tab.
No completion callback focuses an old member after navigation. Focus never sends
requests, retries a write, or changes Shared's login and membership lifecycle.
No dependency, backend contract, environment variable or migration changes.

The [role guide](../roles-ui.md#member-role-keyboard-verification) describes the
real-browser regression and its limits.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — `aria-disabled` instead of disabled controls.** It would require
  rebuilding activation protection; disabled controls preserve the existing mutation
  guards.
- **Recorded — leaving focus on the button that started the change.** A disabled button
  can lose browser focus, and a removed role deletes its button; the stable
  **Roles del miembro** section handles both cases.
- **Recorded — a completion callback that refocuses the member.** None focuses an old
  member after navigation.
- **Recorded — trapping Tab in the inline directory.** Inline content keeps ordinary Tab
  navigation; only the modal traps Tab and Shift+Tab.
