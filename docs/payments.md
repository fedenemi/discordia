# Payments

Discordia uses two payment providers ([ADR 0015](adr/0015-payment-providers.md)):

| Users | Provider | Currency | Points (one-time) | Premium (recurring) |
| --- | --- | --- | --- | --- |
| Billed in Argentina | Mercado Pago | ARS | Checkout Pro via the Orders API | Subscription without plan (preapproval) |
| Billed outside Argentina | PayPal | USD | Orders v2, `CAPTURE` intent | Subscriptions v1 (product, plan, subscription) |

This guide covers the provider accounts and the opt-in local mocks. No Discordia
service calls a provider yet; the owning service, its provider selection and its
Gateway webhook routes belong to the Monetization stories (DIS-93, DIS-94, DIS-95).

## Cost

Neither provider adds a fixed cost: developer accounts, sandboxes and test users are
free and there is no monthly fee. Each charges a fee per real sale. PayPal also charges
for converting USD to ARS, and withdrawing USD to an Argentine bank has historically
been restricted. Check each provider's current fee page, such as
[PayPal Argentina merchant fees](https://www.paypal.com/ar/webapps/mpp/merchant-fees),
before going live.

## Provider accounts

One team member owns each developer account and shares access through the provider,
not by copying credentials. Never paste access tokens, client secrets, webhook secrets
or test-account passwords into Git, Linear, pull requests or logs.

### Mercado Pago

1. Sign in, or create a Mercado Pago account, at
   [mercadopago.com.ar](https://www.mercadopago.com.ar/). A real account is required to
   use the Developers panel.
2. Open [Your integrations](https://www.mercadopago.com.ar/developers/panel/app) and
   create a Checkout Pro application with API type **API de Orders**. The Preferences
   API is marked as soon to be discontinued. Application names are unique across
   Mercado Pago and are only labels: keep the generated `App-Checkout-Pro-…` name or
   choose any free one, and record it in DIS-379. Its credentials also call the
   Subscriptions (preapproval) API.
3. In **Test credentials**, the test access token (`TEST-…`) is a server secret: store
   it only in an ignored `.env` or as a deployment secret. Only the public key may
   reach a client.
4. In **Test accounts**, keep the automatically created account and add one seller and
   one buyer for Argentina. At most 15 test accounts can exist, they cannot be deleted
   and their country is fixed.
5. Pay with the documented [test cards](https://www.mercadopago.com.ar/developers/en/docs/your-integrations/test/cards).
   The cardholder name selects the outcome: `APRO` approves, `CONT` leaves the payment
   pending and `OTHE` rejects it.
6. Once a public HTTPS Gateway route exists, configure **Webhooks** for the
   **Order (Mercado Pago)** and subscription events and store the revealed secret
   signature like the access token.

### PayPal

1. Sign in, or create a PayPal account, at [paypal.com](https://www.paypal.com/ar/).
   Any account opens the developer dashboard; receiving real money later needs a free
   Business account.
2. Open the [developer dashboard](https://developer.paypal.com/dashboard/), choose
   **Sandbox**, and in **Apps & Credentials** create a merchant app named `Discordia`.
   Its client ID identifies the app; its secret is a server secret.
3. In **Testing Tools > Sandbox Accounts**, PayPal creates a personal (buyer) and a
   business (seller) account. Approve sandbox payments with the personal account.
4. Once a public HTTPS Gateway route exists, add a webhook to the app for
   `CHECKOUT.ORDER.APPROVED`, `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.PENDING`,
   `PAYMENT.CAPTURE.DECLINED`, `BILLING.SUBSCRIPTION.ACTIVATED` and
   `BILLING.SUBSCRIPTION.CANCELLED`, and record its webhook ID.

## Local mocks

`mercadopago-mock` and `paypal-mock` are Compose services built from one
`local-payments/` image. They let the future owner develop and test without the
internet or provider accounts. Both sit behind the `payments` profile and do not start
with the normal stack.

New `.env` files from `scripts/local-up.sh` already contain generated mock secrets.
For an existing `.env`, add the `MERCADOPAGO_MOCK_*` and `PAYPAL_MOCK_*` lines from
`.env.example` and generate each secret with:

```bash
python3 -c 'import secrets; print(secrets.token_hex(32))'
```

Start, check and stop them from `discordia-infra`:

```bash
docker compose --profile payments up -d --build --wait mercadopago-mock paypal-mock
docker compose --profile payments ps
docker compose --profile payments stop mercadopago-mock paypal-mock
```

| Variable | Purpose |
| --- | --- |
| `MERCADOPAGO_MOCK_HOST_PORT` | Loopback host port, default `18011`. |
| `MERCADOPAGO_MOCK_PUBLIC_URL` | Browser-reachable base in `checkout_url` and `init_point` links, default `http://127.0.0.1:18011`. Keep its port in sync. |
| `MERCADOPAGO_MOCK_WEBHOOK_SECRET` | Stand-in for the application's secret signature, 32+ characters; placeholders are refused. The owner verifies webhooks with it. |
| `MERCADOPAGO_MOCK_NOTIFICATION_URL` | Optional application-level webhook URL using Compose DNS, for example `http://users:8000/...`; an order's `config.online.callback_url` takes precedence. |
| `PAYPAL_MOCK_HOST_PORT` | Loopback host port, default `18012`. |
| `PAYPAL_MOCK_PUBLIC_URL` | Browser-reachable base in approval links, default `http://127.0.0.1:18012`. Keep its port in sync. |
| `PAYPAL_MOCK_CLIENT_ID` / `PAYPAL_MOCK_CLIENT_SECRET` | Local REST app credentials for `/v1/oauth2/token`. The secret needs 32+ characters; placeholders are refused. |
| `PAYPAL_MOCK_WEBHOOK_ID` | Webhook ID the consumer sends when verifying signatures, default `WH-DISCORDIA-LOCAL`. |
| `PAYPAL_MOCK_WEBHOOK_URL` | Optional webhook URL using Compose DNS. Blank disables delivery. |

Containers reach the mocks at `http://mercadopago-mock:8000` and
`http://paypal-mock:8000`; host tools use ports `18011` and `18012`. These variables
configure only the mocks; no service receives them until its owner maps them.

Both mocks keep state in memory, so a restart forgets every record. Each change is
stored before its webhook is sent in the background. A non-2xx response is retried
twice, and `/mock/` routes redeliver on demand so consumers can test duplicates.
Consumers must verify each webhook and then read the resource back before granting
anything.

### Mercado Pago contract

Provider routes require `Authorization: Bearer <token>`. The mock accepts any value,
so use a placeholder such as `TEST-local-mock`, never a real token. Orders routes
answer errors as `{"errors": [{"code", "message", "details"}]}` with the documented
codes; subscription routes use `{"message", "error", "status", "cause"}`.

| Route | Behavior |
| --- | --- |
| `POST /v1/orders` | Checkout Pro via the Orders API. Requires `X-Idempotency-Key` (≤128 characters), `type: online`, `processing_mode: manual` and a decimal-string `total_amount`. Optional `items[]` (`title`, `quantity`, decimal-string `unit_price`; their sum must equal `total_amount`), `external_reference`, `description`, `payer.email`, `capture_mode` and `config.online.{success_url,pending_url,failure_url,auto_return,callback_url}`. Returns `201` with an `ORDTST01…` `id`, `status: created` and a `checkout_url`. Repeating a key with the same body returns the same order with `200`; reusing it for another body is `409` `idempotency_key_already_used`. Unknown properties, mismatched totals and a payer without email fail with the documented `400` codes. |
| `GET /checkout/v1/redirect?order_id=…` | Buyer page with **Approve (APRO)**, **Leave pending (CONT)** and **Reject (OTHE)**. The single attempt sets the order to `processed/accredited`, `processing/in_process` or `failed/processing_error`, adds `transactions.payments[0]`, and redirects with `303` to `success_url`, `pending_url` or `failure_url` plus `order_id`, `status` (`approved`, `pending`, `rejected`), `payment_id`, `collection_id`, `collection_status`, `external_reference`, `payment_type` and `site_id`. A settled order cannot be paid again. |
| `GET /v1/orders/{id}` | Returns the order, including `status`, `status_detail`, `total_paid_amount` and `transactions.payments[]`; `404` `order_not_found` otherwise. |
| `POST /preapproval` | Requires `reason`, `payer_email`, `back_url` and `auto_recurring` (`frequency`, `frequency_type` `days` or `months`, `transaction_amount`). Creates a `pending` subscription with a 32-hex `id` and an `init_point`. Card-token creation is not simulated. |
| `GET /subscriptions/checkout?preapproval_id=…` | Consent page; **Authorize** sets `authorized`, increments `version`, sets `next_payment_date` and redirects to `back_url?preapproval_id=…`. |
| `GET /preapproval/{id}` | Returns the stored subscription. |
| `PUT /preapproval/{id}` | Accepts only `{"status": "cancelled"}`. Repeating it returns the same record without a new version or webhook. |
| `POST /mock/orders/{id}/notifications`, `POST /mock/preapproval/{id}/notifications` | Mock-only redelivery. |

Order webhooks go to the order's `config.online.callback_url`, or else to
`MERCADOPAGO_MOCK_NOTIFICATION_URL`; subscriptions use only the latter. The target
receives `?data.id=<id>&type=<topic>` and a body such as
`{"type": "order", "action": "order.processed", "data": {"id": "ORDTST01…", "status": "processed", "transactions": {…}, …}, …}`.
Mercado Pago documents `order.processed`; the mock sends `order.<status>` for the other
outcomes too. Each attempt carries a new `x-request-id` and
`x-signature: ts=<ms>,v1=<hex>`, the HMAC-SHA256 of
`id:<data.id lowercased>;request-id:<x-request-id>;ts:<ts>;` keyed with the webhook
secret; order IDs are uppercase, so lowercase them before verifying. Mercado Pago's
guide describes `ts` in milliseconds while its example shows seconds, so confirm the
unit against the sandbox before enforcing freshness. Subscription `action` values are
not documented; the mock sends `updated`.

### PayPal contract

Call `POST /v1/oauth2/token` with HTTP Basic `client_id:secret` and the form body
`grant_type=client_credentials`; every API route below requires the returned bearer
token. Errors use `{"name", "message", "debug_id", "details", "links"}`; OAuth and
token errors use `{"error", "error_description"}`. Creates and captures accept
`PayPal-Request-Id`: repeating an ID returns the stored result with `200` instead of
acting again.

| Route | Behavior |
| --- | --- |
| `POST /v2/checkout/orders` | Requires `intent: CAPTURE` and exactly one `purchase_units` entry with `amount.currency_code` and a decimal-string `amount.value`. Optional `reference_id`, `custom_id`, `invoice_id`, `description`, and `return_url`/`cancel_url` under `payment_source.paypal.experience_context` (status `PAYER_ACTION_REQUIRED`, link `payer-action`) or the deprecated `application_context` (status `CREATED`, link `approve`). Returns `201` with a 17-character `id`. |
| `GET /checkoutnow?token=…` | Buyer page: **Pay (capture completes)**, **Pay (capture pending)**, **Pay (capture declined)** or **Cancel and return**. Paying sets `APPROVED`, sends `CHECKOUT.ORDER.APPROVED` and redirects to `return_url?token=<order>&PayerID=<payer>`; cancelling redirects to `cancel_url?token=<order>`. |
| `GET /v2/checkout/orders/{id}` | Returns the order. |
| `POST /v2/checkout/orders/{id}/capture` | Captures once with the outcome chosen on the buyer page and sends `PAYMENT.CAPTURE.COMPLETED`, `.PENDING` or `.DECLINED`. The order becomes `COMPLETED` in every case, so grant only when `purchase_units[0].payments.captures[0].status` is `COMPLETED`. Unapproved orders fail with `422` `ORDER_NOT_APPROVED`; a second capture without the same `PayPal-Request-Id` fails with `ORDER_ALREADY_CAPTURED`. |
| `POST /v1/catalogs/products` | Requires `name` and `type` (`PHYSICAL`, `DIGITAL` or `SERVICE`); returns a `PROD-…` ID. |
| `POST /v1/billing/plans` | Requires an existing `product_id`, `name`, `payment_preferences` and exactly one `REGULAR` billing cycle with `sequence: 1`, `frequency` and `pricing_scheme.fixed_price`. Plans are always `ACTIVE`; trials are rejected. |
| `POST /v1/billing/subscriptions` | Requires an existing `plan_id`; optional `custom_id`, `subscriber.email_address` and `application_context.{return_url,cancel_url}`. Returns `APPROVAL_PENDING`, an `approve` link and sends `BILLING.SUBSCRIPTION.CREATED`. |
| `GET /webapps/billing/subscriptions?ba_token=…` | Approval page; **Agree and subscribe** sets `ACTIVE` with `billing_info.next_billing_time`, sends `BILLING.SUBSCRIPTION.ACTIVATED` and redirects to `return_url?subscription_id=…&ba_token=…`. |
| `GET /v1/billing/subscriptions/{id}` | Returns the subscription. |
| `POST /v1/billing/subscriptions/{id}/cancel` | Requires `reason`; returns `204` and sends `BILLING.SUBSCRIPTION.CANCELLED`. Cancelling a non-active subscription fails with `422` `SUBSCRIPTION_STATUS_INVALID`, so owners must treat that as already done. |
| `POST /v1/notifications/verify-webhook-signature` | Returns `{"verification_status": "SUCCESS"}` only for an unaltered event, its delivery headers and the configured webhook ID; otherwise `FAILURE`. |
| `GET /v1/notifications/webhooks-events/{id}` | Returns a stored event. |
| `POST /mock/webhooks-events/{id}/resend` | Mock-only redelivery with the original event ID. |

Webhooks go to `PAYPAL_MOCK_WEBHOOK_URL` with the `PAYPAL-TRANSMISSION-ID`,
`-TRANSMISSION-TIME`, `-TRANSMISSION-SIG`, `-CERT-URL` and `-AUTH-ALGO` headers and an
event envelope (`id`, `event_type`, `resource_type`, `resource`, …). The mock signs
with an internal HMAC key (`LOCAL-MOCK-HMAC-SHA256`) instead of PayPal's certificate,
so verify through the postback route above. Deduplicate by event `id`, which a resend
keeps.

### Walkthrough

```bash
mp=http://127.0.0.1:18011
curl -s -H 'Authorization: Bearer TEST-local-mock' -H 'Content-Type: application/json' \
  -H "X-Idempotency-Key: $(python3 -c 'import uuid; print(uuid.uuid4())')" "$mp/v1/orders" \
  -d '{"type":"online","processing_mode":"manual","total_amount":"1500.00","external_reference":"order-1","items":[{"title":"500 points","quantity":1,"unit_price":"1500.00"}]}'
```

Open the returned `checkout_url` and click **Approve (APRO)**, then read the order with
`GET $mp/v1/orders/<id>`.

```bash
pp=http://127.0.0.1:18012
token=$(curl -s -u "discordia-local-paypal-client:<PAYPAL_MOCK_CLIENT_SECRET>" \
  -d grant_type=client_credentials "$pp/v1/oauth2/token" | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')
curl -s -H "Authorization: Bearer $token" -H 'Content-Type: application/json' "$pp/v2/checkout/orders" \
  -d '{"intent":"CAPTURE","purchase_units":[{"custom_id":"order-2","amount":{"currency_code":"USD","value":"4.99"}}]}'
```

Open the `approve` link, pay, then capture with
`POST $pp/v2/checkout/orders/<id>/capture` using the same bearer token and a
`PayPal-Request-Id`.

### Limits and integration

The mocks never contact a provider, approximate months as 30 days and years as 365,
accept HTTP webhook URLs for Compose DNS, and do not simulate renewal charges,
refunds, chargebacks, disputes, trials, multiple purchase units, authorize intent,
card tokenization or provider outages. Validate each final integration once against
the real sandbox.

When an owner integrates, it should read each provider's base URL from configuration
(`https://api.mercadopago.com` and `https://api-m.sandbox.paypal.com` or
`https://api-m.paypal.com`; the mocks locally), keep credentials in runtime secrets,
and remove the `payments` profile in the same change so the stack starts its
dependencies.
