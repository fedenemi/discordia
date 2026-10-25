# Android channel permission editing

Status: accepted.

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

The [Shared decision](0020-channel-role-overrides-client.md) owns revisions and
recovery; the [client guide](../channel-role-overrides.md) owns the walkthrough
and verification commands.
