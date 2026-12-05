> English translation of [`0032-channel-role-overrides-client.md`](0032-channel-role-overrides-client.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Shared channel permission editor

Status: accepted.

Numbering: this record was `0020-channel-role-overrides-client.md` until 2026-12-04. It
became 0030 because the number 0020 was already taken by the older
[Web voice activity record](0020-web-voice-activity-en.md); the decision is unchanged.
On the same date it became 0032, because 0030 had already been given to the
[session expiry record](0030-session-expiry-during-use-en.md) before this renumbering.

## Context

Servers supports per-channel role overrides with three states (inherit, allow and
deny) and evaluates them under its own precedence and delegation rules. Web and
Android both edit them, so the model, transport and recovery rules must not
diverge per platform. A save can conflict with another role's edit in the same
channel or lose its response, and the channel's edit revision is a server counter
that can exceed JavaScript's safe integer range. A draft must survive token renewal
and a hidden dialog, but not logout or a change of scope.

## Decision

Keep one model, Gateway adapter and editor owner in Shared. Web and Android
provide controls; Servers evaluates access. Inherit, allow and deny stay distinct:
an unchecked boolean cannot represent both “use the normal rule” and “forbid here.”

Send complete allow/deny sets with the channel's observed edit revision. Keep
revisions as decimal strings because valid server counters can exceed JavaScript's
safe integer range. Editing another role in the channel can invalidate this form;
the role's own revision and channel metadata revision are unrelated.

Reuse the existing authenticated role transport, including its deadline, session
checks and single-attempt writes. Reset inheritance with an empty PUT; implementing
a second DELETE client would add no behavior to this editor.

After conflict or an uncertain save, preserve the draft, read again, and require
explicit adoption before another save. Automatic replay could overwrite a later
edit. Discarding a draft is not evidence that an uncertain server write rolled back.
An acknowledged save remains successful if follow-up navigation refresh fails.

Own state by server, channel, role, adapter and logical login. Token renewal keeps
the draft; logout or scope replacement retires requests and late results. Keep the
owner mounted while its dialog is hidden so closing it does not erase recovery.

## Consequences

Recovery needs an explicit review step. Canceling local work cannot undo a remote
commit. Navigation's management flag is a presentation hint, never authorization.
Visible channels may have gaps in their saved positions after access filtering.
Preserve those positions and sort them; renumbering would misrepresent saved order.
No client login protocol, dependency, environment variable or migration changes.

The [Servers contract](../../../discordia-servers/docs/contracts/channel-role-overrides-v1.md)
and [policy ADR](../../../discordia-servers/docs/adr/0011-channel-role-overrides-en.md)
own precedence, delegation and event delivery. The [client guide](../channel-role-overrides.md)
defines the exported interface and verification path.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — one boolean per permission.** An unchecked box cannot represent both "use
  the normal rule" and "forbid here"; inherit, allow and deny stay distinct.
- **Recorded — numeric revisions.** Valid server counters can exceed JavaScript's safe
  integer range, so revisions stay decimal strings.
- **Recorded — a second DELETE client to reset inheritance.** It would add no behavior to
  this editor; an empty PUT resets.
- **Recorded — automatic replay after a conflict or an uncertain save.** It could
  overwrite a later edit; the draft is preserved, read again and adopted explicitly.
- **Recorded — unmounting the owner when its dialog is hidden.** Closing would erase
  recovery.
- **Recorded — renumbering saved channel positions after access filtering.** It would
  misrepresent the saved order.
- **Comparable — one model and adapter per platform.** The model, Gateway adapter and
  editor owner live in Shared; Web and Android only provide controls.
