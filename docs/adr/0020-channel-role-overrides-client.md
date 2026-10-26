# Shared channel permission editor

Status: accepted.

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
and [policy ADR](../../../discordia-servers/docs/adr/0011-channel-role-overrides.md)
own precedence, delegation and event delivery. The [client guide](../channel-role-overrides.md)
defines the exported interface and verification path.
