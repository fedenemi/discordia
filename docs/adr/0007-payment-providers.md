# ADR 0007: Mercado Pago as the payment provider

- Status: Accepted
- Date: 2026-11-11
- Issue: DIS-379
- Related: DIS-16, DIS-93, DIS-94, DIS-95

## Context

The Monetization epic needs two real-money flows: one-time purchases of point packs
(DIS-95) and a recurring Premium subscription that users can cancel (DIS-94, DIS-93).
Discordia is a university project run from Argentina, so the provider must:

- be free to integrate and test, with charges only on real sales;
- accept a developer account created from Argentina without misrepresenting the
  team's country;
- support both one-time checkout and recurring billing with webhooks;
- be possible to imitate locally so services can be developed and tested offline.

The free options compared on 2026-11-11 were:

| Option | Argentina sign-up | One-time and recurring | Local double |
| --- | --- | --- | --- |
| Mercado Pago (Checkout Pro, Subscriptions) | Native; ARS and local cards | Yes | None official |
| Stripe (test mode, sandboxes) | Not offered: the sign-up country list excludes Argentina | Yes | Official stateless `stripe-mock` |
| PayPal REST sandbox | Yes; no ARS settlement | Yes | None official |
| Polar.sh sandbox | Sandbox yes; payouts follow Stripe Connect countries | Yes | None |
| Lemon Squeezy test mode | Yes | Yes | None |

Stripe has the best local tooling, but registering under another country to obtain an
account would break its terms, so it is excluded rather than ranked.

## Decision

Use Mercado Pago:

- **Checkout Pro preferences** (`POST /checkout/preferences`, `GET /v1/payments/{id}`)
  for point purchases.
- **Subscriptions without an associated plan** (`POST /preapproval`,
  `GET`/`PUT /preapproval/{id}`) for Premium and its cancellation.
- **Signed webhooks** (`x-signature`, HMAC-SHA256 over
  `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`) as the trigger to re-read the
  resource; the webhook body is never trusted as the payment state.

Infra provides an opt-in Compose service, `payments-mock`, built from
`local-payments/`. It imitates only those endpoints, renders local checkout pages for
the approve/pending/reject outcomes of the documented test cardholders `APRO`, `CONT`
and `OTHE`, and signs webhooks with a generated local secret. Setup and the exact mock
contract are in the [Mercado Pago guide](../payments-mercado-pago.md).

The owning business service is not decided here. DIS-93, DIS-94 and DIS-95 currently
carry the Users label; the owner records its own payment, entitlement and idempotency
decisions when that work starts.

## Consequences

- The team needs one Mercado Pago developer account and application. Test credentials,
  test users (at most 15, not deletable, country fixed at creation) and the webhook
  secret stay in ignored files or deployment secrets, never in Git or Linear.
- Real webhooks require a public HTTPS notification URL. Local development uses the mock
  over the private Compose network instead; deployed testing needs a Gateway route that
  the owner will add.
- Local development no longer depends on the provider being reachable, but the mock is
  not proof of provider behavior: it keeps state in memory, accepts any bearer token,
  approximates months as 30 days, and does not simulate renewal charges, refunds,
  chargebacks, plans or card tokenization. Integration must still be checked once
  against the Mercado Pago sandbox.
- Subscription webhook `action` values are not documented by Mercado Pago; the mock
  sends `updated`. Consumers must re-fetch the preapproval and decide from its status.
- Choosing a provider without an official local image adds a small Infra-owned image
  to maintain. If the team later moves to another provider, this ADR is superseded and
  `local-payments/` is replaced, without changing any service contract today.
