> English translation of [`0001-browser-staff-session.md`](0001-browser-staff-session.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0001: Browser staff session and shared Gateway client

- Status: Accepted
- Date: 2026-10-19

## Context

Backoffice needs staff access using the existing Users/Gateway session contract.
The browser must renew single-use refresh credentials without creating competing
rotations, persisting readable credentials, or confusing permission failures with logout.

## Decision

- Keep a separate monochrome admin theme: black surfaces, gray borders, white
  actions and system fonts. Public-client theme changes should not restyle staff
  controls. The shared Backoffice header belongs to this application.
- Keep the access token and Users-returned identity in memory. Request cookie delivery
  for refresh credentials; recover memory through refresh after a reload. Never store
  tokens in Web Storage. HttpOnly prevents reading the refresh cookie, but does not
  make an application with script injection safe.
- Use one direct session store with React's external-store subscription and native
  `fetch`. No state-management dependency, second auth server, or BFF is needed for
  the current contract. Staff is read from validated login/refresh responses, never
  decoded from the JWT or accepted from local storage.
- Deny non-staff UI access and revoke the session just created/restored. Backend
  owners must still authorize every administrative operation; route guards are UX.
- Share one refresh promise inside a tab and a Web Lock around every cookie mutation
  across same-origin tabs. Require browser storage and Web Locks over HTTPS or local
  loopback. Do not silently fall back to uncoordinated rotations.
- Store only a non-secret session ID/change marker to clear stale tabs after login,
  logout or invalid refresh. Other tabs must explicitly restore or sign in. This
  marker never grants access. Generation checks discard superseded auth responses.
- Features use `src/lib/api/client.ts`. Refresh shortly before access expiry or once
  after `401 invalid_session`, then replay only that rejected request. Never replay
  after a network failure, arbitrary 401, or 403. Reject streaming request bodies and
  discard results/retries when the local session changes to another identity.
- Bound HTTP requests to ten seconds, disable caching and redirects, and validate
  session responses at runtime. Keep upstream messages out of UI errors. A second
  invalid-session rejection clears local auth; 403/503 and network errors do not
  prove credentials are invalid. Failed refresh blocks the panel until recovery;
  failed logout offers retry without claiming confirmed revocation.

## Alternatives and consequences

Persisting access tokens in localStorage would simplify reloads but extend their
exposure to script-readable storage. A new BFF could move access tokens server-side,
but adds a runtime and cookie/CSRF contract without a current requirement.
Uncoordinated refresh or blind retries conflict with Users' single-use rotation.

The existing cookie belongs to a host/path, not a port. Web and Backoffice should
use different loopback hosts locally to avoid sharing it. Web Locks and change
markers cannot coordinate different origins. HTTPS deployments retain Users'
Secure/Partitioned cookie policy and exact origin allowlist; host topology and
browser compatibility must be verified when deployment is implemented.

No backend API, database migration, role-management feature, or new dependency is
introduced. Users' [session ADR](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-en.md)
remains authoritative for rotation, absolute expiry, cookies and revocation.
