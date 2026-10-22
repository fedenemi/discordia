# ADR 0005: Confirm user reactivation and require a fresh login

- Status: Accepted
- Date: 2026-10-22

## Context

The staff directory already discovers suspended accounts. Users already owns
reactivation, audit and revocation. Backoffice needs to expose that command
without implying that restoring an account restores its previous sessions.

## Decision

- Show Reactivate on suspended rows. Review the fixed name, email and UUID;
  explain that the person must sign in again. Users still checks staff permission.
- Reuse the shared session client for the bodyless reactivation POST. Only its
  empty `204` confirms success, including an already-active account.
- Lock selection during review and submission. Cancel sends nothing; prevent
  double submission and ignore late responses after unmount.
- Restart the applied directory filters from page one after confirmation. Keep
  command success separate from a failed list refresh.
- Preserve shared session renewal. An uncertain network outcome needs deliberate
  reconfirmation; aborting a request cannot undo a committed backend change.

## Alternatives and consequences

Optimistically changing a row could claim access was restored before Users
commits. Refetching keeps Users authoritative and avoids stale cursor anchors;
the account can disappear from a suspended-only filter.

Automatic retry after a lost response hides an uncertain outcome. Users makes
repeated reactivation safe, but the staff member still chooses whether to resend.
No separate login, session store, backend change or dependency is needed.

Existing session choices remain in [ADR 0001](0001-browser-staff-session.md).
Users owns the [reactivation contract](../../../discordia-users/README.md#administrative-account-reactivation),
including keeping old credentials invalid and preserving a fresh login on repeats.
