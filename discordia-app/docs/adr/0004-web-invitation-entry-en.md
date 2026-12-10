> English translation of [`0004-web-invitation-entry.md`](0004-web-invitation-entry.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Web invitation entry

Status: accepted for DIS-128.

## Context

Invitations arrive as an existing `/invite#token=<bearer>` link. The bearer is a shareable secret that adds the person to a server when redeemed, so Web must turn opening the link into a deliberate join. The person may not be signed in yet, may open the link without meaning to join, or may be banned, and Servers intentionally answers a ban and an unusable invitation with the same `404`. Redemption changes membership on the server, so a timeout or lost response can hide a committed join. Android users also need a way to continue from the same link in the app.

## Decision

Web accepts the existing `/invite#token=<bearer>` link, removes its fragment from browser history immediately, and keeps the bearer only in the mounted tab. Opening the link does not join: the person must have a login session and confirm. Login or registration in that tab returns to the confirmation. A reload or new login loses the pending bearer; the person can reopen the original link.

The page also offers an explicit Android handoff through the existing `discordia` scheme. It passes the bearer only after the person chooses to open the app; the native lifecycle is recorded in [the Mobile decision](0005-mobile-invitation-entry-en.md).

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
  in the request body. [ADR 0003](0003-password-recovery-links-en.md) records, for the
  recovery proof, that a path or query value is included in the initial HTTP request.

## Consequences

- Opening an invitation link never joins by itself: a login session and an explicit confirmation in that tab are required.
- A reload or new login loses the pending bearer, so the person must reopen the original link; this is the cost of not persisting it.
- Web cannot tell a ban from an unusable invitation and shows one safe unavailable message.
- After a timeout or lost response the join may already be committed. Web reports uncertainty and offers the current server list; cancelling a pending browser request does not undo membership.
- The client neither stores nor infers membership locally; the opened server shows current Servers data.
- No dependency, schema, configuration or Gateway contract is added.
