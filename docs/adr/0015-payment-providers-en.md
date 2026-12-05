> English translation of [`0015-payment-providers.md`](0015-payment-providers.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0015: Mercado Pago and PayPal as payment providers

- Status: Accepted
- Date: 2026-11-11
- Issue: DIS-379
- Related: DIS-16, DIS-93, DIS-94, DIS-95
- Renumbered: 2026-12-04, from 0007 to 0015. Two records carried the number 0007;
  [platform status](0007-platform-status-ownership-and-polling-en.md) was committed first
  and keeps it. The decision below is unchanged.

## Context

The Monetization epic needs two real-money flows: one-time purchases of point packs
(DIS-95) and a recurring Premium subscription that users can cancel (DIS-94, DIS-93).
Discordia is a university project run from Argentina, and users outside Argentina
must be billable in USD. The providers must:

- add no monetary cost to integrate and test, with fees only on real sales;
- accept developer accounts created from Argentina without misrepresenting the
  team's country;
- support one-time checkout and recurring billing with webhooks;
- be possible to imitate locally so services can be developed and tested offline.

The free options compared on 2026-11-11 were:

| Option | Argentina sign-up | Currencies for this team | One-time and recurring | Local double |
| --- | --- | --- | --- | --- |
| Mercado Pago (Checkout Pro, Subscriptions) | Native; local cards | ARS only for an Argentine account; USD only through a cross-border program not documented for Argentina | Yes | None official |
| PayPal REST (Orders v2, Subscriptions v1) | Yes; Argentine accounts receive USD from abroad | USD and other PayPal currencies; no ARS | Yes | None official |
| Stripe (test mode, sandboxes) | Not offered: the sign-up country list excludes Argentina | — | Yes | Official stateless `stripe-mock` |
| Polar.sh, Lemon Squeezy, Paddle (merchants of record) | Sandboxes yes; Argentine payouts unconfirmed (Polar pays out through Stripe) | USD | Yes | None |

Stripe has the best local tooling, but registering under another country would break
its terms, so it is excluded rather than ranked. Merchants of record charge about
5% + 50¢ per sale and could not be confirmed to pay out to Argentina.

## Decision

Use two providers, selected per purchase:

- **Mercado Pago** for users billed in Argentina, in ARS: Checkout Pro through the
  Orders API (`POST /v1/orders` with `X-Idempotency-Key`, `GET /v1/orders/{id}`) for
  points and subscriptions without a plan (`POST /preapproval`,
  `GET`/`PUT /preapproval/{id}`) for Premium. Mercado Pago marks the older Checkout Pro
  Preferences API as soon to be discontinued, so it is not used. Webhooks carry an
  HMAC-SHA256 `x-signature` over `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`.
- **PayPal** for users billed outside Argentina, in USD: Orders v2 with `CAPTURE`
  intent for points and Subscriptions v1 (product, plan, subscription, cancel) for
  Premium. Webhooks are verified through `POST /v1/notifications/verify-webhook-signature`
  or PayPal's certificate signature.

With both providers, a webhook only triggers a read of the payment, order or
subscription; its body is never trusted as the payment state. How a purchase is
assigned to a provider (for example a billing country chosen at checkout) belongs to
the owning service.

Infra provides two opt-in Compose services behind the `payments` profile, built from
one `local-payments/` image: `mercadopago-mock` and `paypal-mock`. They imitate only
the endpoints above, render local buyer pages for each test outcome and deliver signed
webhooks. Setup and the exact mock contracts are in the [payments guide](../payments.md).

The owning business service is not decided here. DIS-93, DIS-94 and DIS-95 currently
carry the Users label; the owner records its own payment, entitlement, currency and
idempotency decisions when that work starts.

## Alternatives discarded

This section was added on 2026-12-04. It restates, as a list, the options the Context
table and the Decision above already compare; it adds no new evaluation.

- **Stripe.** Its sign-up country list does not include Argentina, and registering
  under another country would break its terms. It is excluded for that reason, even
  though its official `stripe-mock` is the best local tooling of the options compared.
- **A merchant of record (Polar.sh, Lemon Squeezy, Paddle).** Each charges about
  5% + 50¢ per sale, bills in USD only, and could not be confirmed to pay out to
  Argentina (Polar pays out through Stripe).
- **Mercado Pago as the only provider.** An Argentine account bills in ARS; USD is
  available only through a cross-border program that is not documented for Argentina,
  so users outside Argentina could not be billed in USD.
- **PayPal as the only provider.** PayPal does not bill in ARS, so users in Argentina
  could not be billed in their own currency.
- **Mercado Pago's Checkout Pro Preferences API.** Mercado Pago marks it as soon to be
  discontinued, so point purchases use the Orders API instead.

## Consequences

- No new monetary cost: both developer accounts, sandboxes and test users are free,
  neither provider charges a monthly fee, and both charge per real sale. PayPal adds a
  currency-conversion fee when USD is converted to ARS, and withdrawing USD to an
  Argentine bank has historically been restricted.
- The team needs one Mercado Pago application and one PayPal REST app. Access tokens,
  client secrets, webhook secrets and test-account passwords stay in ignored files or
  deployment secrets, never in Git or Linear.
- The owner implements two adapters with different authentication, idempotency and
  webhook verification, and must grant each order or Premium period at most once even
  if both providers or repeated webhooks report it.
- Real webhooks require public HTTPS URLs. Local development uses the mocks over the
  private Compose network; deployed testing needs Gateway routes the owner will add.
- The mocks are not proof of provider behavior: they keep state in memory, approximate
  billing periods, and do not simulate renewal charges, refunds, disputes, trials or
  card tokenization. The PayPal mock signs webhooks with an internal HMAC key, so only
  the verification postback works locally, not certificate verification. Integration
  must still be checked once against each real sandbox.
- If the team later replaces a provider, this ADR is superseded and the matching mock
  module is replaced, without changing any service contract today.
