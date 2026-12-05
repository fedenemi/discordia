> English translation of [`0002-confirmed-user-suspension.md`](0002-confirmed-user-suspension.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0002: Explicit account selection and confirmed suspension

- Status: Accepted
- Date: 2026-10-19

## Context

Staff needs to suspend accounts before the separate paginated user directory is
available. The session, Gateway client and Users suspension contract already exist.

## Decision

- Accept a complete UUID, normalize it, and show that exact ID in a separate
  confirmation step. Cancel sends nothing; submission locks the target and controls.
  Keep this action in `features/users` so the user directory can later supply selection.
- Use the shared authenticated client for a bodyless
  `POST /api/v1/users/admin/{id}/suspensions`. Users authorizes staff and owns the
  atomic status, audit and credential transition. No privileged client credentials.
- Show confirmed suspension only after the empty success response. This also covers
  an already-suspended account. It is a command result, not a continuously live view.
- Preserve the shared client's single renewal/replay after `401 invalid_session`:
  Gateway rejected that request before the operation. A 403 does not renew or log out.
- Never replay an uncertain network outcome automatically. Keep the reviewed ID,
  explain that the command may have succeeded, and require another explicit
  confirmation. Aborting client work cannot undo a server commit.

## Alternatives and consequences

Implementing a searchable directory here would duplicate its separately owned work.
UUID selection keeps this action independent, but staff must obtain and verify the
ID elsewhere; it does not confirm a person's name or email. An optimistic status
would look faster but could falsely announce suspension after a rejected request.

The interface confirms account suspension and session revocation, not instantaneous
closure of every WebSocket. Existing backend decisions remain in the Users
[session ADR](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-en.md)
and Backoffice [session ADR](0001-browser-staff-session-en.md).
