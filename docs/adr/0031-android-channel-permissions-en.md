> English translation of [`0031-android-channel-permissions.md`](0031-android-channel-permissions.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Android channel permission editing

Status: accepted.

Numbering: this record was `0023-android-channel-permissions.md` until 2026-12-04. It
became 0031 because the number 0023 was already taken by the older
[Web camera record](0023-web-camera-en.md); the decision is unchanged.

## Context

Android administrators need the same per-channel role overrides as Web, edited
through Shared's editor and Gateway adapter, whose revisions and recovery are
defined by the [Shared decision](0032-channel-role-overrides-client-en.md). On Android
the controls live in a native Sheet that Back, Close and management navigation can
hide, which must not erase an uncertain save. Channel permission management and
channel deletion are separate powers with different owners and eligible actors.
Consent given for one draft must not carry over to a changed choice, target or
login.

## Decision and reason

- Reuse Shared's editor and Gateway adapter. Android presents choices; Servers
  evaluates access. Reimplementing the policy in native controls would create a
  second rulebook.
- Open from Channels management using the permission-management hint, independent
  of channel deletion. These powers have different owners and eligible actors.
- Keep the editor owner outside the native Sheet and mounted after first use.
  Back/Close and management navigation hide presentation; unmounting on close
  would erase an uncertain save and invite an accidental repeat.
- Keep selection fixed while a draft or unresolved save exists. Explicit discard
  or adoption precedes choosing another target, avoiding silent loss of work.
- Separate review from confirmation and bind consent to the current draft. A
  changed choice, target or login cannot reuse consent for another replacement.
- Show only text/voice-applicable radio choices. Three states distinguish ordinary
  inheritance from an explicit restriction; a checkbox cannot express that.

## Consequences

Closing is not undo. Restoring inheritance is a draft edit until confirmed.
Conflicts and lost replies require a fresh read and explicit adoption. Renewing a
token preserves the logical login's draft; logout or login replacement retires it.
Drafts live in memory. A new process restores the ordinary session and reads saved
rules; it does not restore unsaved edits.
No new backend contract, dependency, migration or application variable is needed.
Native test-renderer integration does not establish installed-device acceptance.

The [Shared decision](0032-channel-role-overrides-client-en.md) owns revisions and
recovery; the [client guide](../channel-role-overrides.md) owns the walkthrough
and verification commands.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ The options below are taken from this ADR or a linked document; this
section only gathers them.

- **Recorded — reimplementing the policy in native controls.** It would create a second
  rulebook; Android reuses Shared's editor and Gateway adapter.
- **Recorded — tying the entry to channel-deletion authority.** The two powers have
  different owners and eligible actors.
- **Recorded — an editor owner inside the Sheet, unmounted on close.** It would erase an
  uncertain save and invite an accidental repeat.
- **Recorded — choosing another target while a draft or unresolved save exists.** It
  would lose work silently; explicit discard or adoption comes first.
- **Recorded — one confirmation reused across changes.** Consent is bound to the current
  draft, so a changed choice, target or login cannot reuse it.
- **Recorded — a checkbox per permission.** It cannot distinguish ordinary inheritance
  from an explicit restriction.
