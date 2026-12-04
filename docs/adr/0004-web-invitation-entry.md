# Web invitation entry

Status: accepted for DIS-128.

## Decision

Web accepts the existing `/invite#token=<bearer>` link, removes its fragment from browser history immediately, and keeps the bearer only in the mounted tab. Opening the link does not join: the person must have a login session and confirm. Login or registration in that tab returns to the confirmation. A reload or new login loses the pending bearer; the person can reopen the original link.

The page also offers an explicit Android handoff through the existing `discordia` scheme. It passes the bearer only after the person chooses to open the app; the native lifecycle is recorded in [the Mobile decision](0005-mobile-invitation-entry.md).

The shared client sends the bearer in the body of `POST /api/v1/servers/invitations/redeem` through Gateway with the current access token. It checks that the same Users login is still active when the response arrives. `201` and `200` both open the returned server; the existing server detail and member list fetch current Servers data. The client does not store or infer membership locally.

Servers intentionally gives the same `404` for an unusable invitation and a ban. Web shows one safe unavailable message, so it cannot identify a ban specifically. A timeout or lost response may follow a committed join; Web reports uncertainty and offers the current server list before another attempt. Cancelling a pending browser request does not undo a committed membership.

## Why

Persisting the bearer to survive reload would retain a shareable secret beyond this visit. Auto redeeming on page load would change membership just by opening a link. Client-side ban or validity checks would duplicate Servers policy and could reveal protected information. This route adds no dependency, schema, configuration, or Gateway contract.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision
above is unchanged._ **Recorded** options are already rejected in this ADR or in a linked
document. **Comparable** options are ruled out by the constraints cited; the repository
does not record that they were evaluated when the decision was made.

- **Recorded — persisting the bearer so that it survives a reload.** It would retain a
  shareable secret beyond this visit; the person can reopen the original link.
- **Recorded — redeeming automatically when the page loads.** It would change
  membership just by opening a link; a login session and an explicit confirmation are
  required.
- **Recorded — ban or validity checks in the client.** They would duplicate Servers
  policy and could reveal protected information; Servers answers an unusable
  invitation and a ban with the same `404`.
- **Comparable — carrying the bearer in the path or query of the landing link, or in
  the redemption URL.** The link uses the fragment and the redemption sends the bearer
  in the request body. [ADR 0003](0003-password-recovery-links.md) records, for the
  recovery proof, that a path or query value is included in the initial HTTP request.
