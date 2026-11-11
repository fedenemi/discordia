# Mercado Pago payments

Discordia uses Mercado Pago for paid features ([ADR 0007](adr/0007-mercado-pago-payment-provider.md)):
Checkout Pro for one-time point purchases and subscriptions without a plan for
Premium. This guide covers the team's provider account and the opt-in local mock.
No Discordia service calls the provider yet; the owning service and its Gateway
webhook route belong to the Monetization stories (DIS-93, DIS-94, DIS-95).

## Provider account

One team member owns the developer account and shares access through Mercado Pago,
not by copying credentials.

1. Sign in, or create a Mercado Pago account, at
   [mercadopago.com.ar](https://www.mercadopago.com.ar/). A real account is required to
   use the Developers panel; creating it and testing are free.
2. Open [Your integrations](https://www.mercadopago.com.ar/developers/panel/app) and
   create an application named `Discordia` for online payments with Checkout Pro and
   subscriptions.
3. In the application, open **Test credentials**. The test access token (`TEST-…`) is
   a server secret: store it only in an ignored `.env` or as a deployment secret. The
   public key is the only value a client may receive.
4. In **Test accounts**, keep the automatically created account and add one seller and
   one buyer for Argentina. Mercado Pago allows at most 15 test accounts, they cannot
   be deleted, and their country cannot change, so create only what the team needs.
5. Pay with the documented [test cards](https://www.mercadopago.com.ar/developers/en/docs/your-integrations/test/cards).
   The cardholder name selects the outcome: `APRO` approves, `CONT` leaves the payment
   pending and `OTHE` rejects it.
6. Configure webhooks only once a public HTTPS Gateway route exists, under
   **Webhooks > Configure notifications**, for the `payment` and
   `subscription_preapproval` topics. Reveal the generated secret signature and store
   it like the access token. Mercado Pago does not accept `localhost` notification URLs.

Never paste access tokens, webhook secrets or test-account passwords into Git, Linear,
pull requests or logs.

## Local mock

`payments-mock` is a Compose service built from `local-payments/`. It imitates the
endpoints in the table below so the future owner can develop and test without the
internet or a provider account. It is behind the `payments` profile and does not start
with the normal stack.

New `.env` files from `scripts/local-up.sh` already contain a generated
`PAYMENTS_MOCK_WEBHOOK_SECRET`. For an existing `.env`, add the four
`PAYMENTS_MOCK_*` lines from `.env.example` and generate the secret with:

```bash
python3 -c 'import secrets; print(secrets.token_hex(32))'
```

Start, check and stop it from `discordia-infra`:

```bash
docker compose --profile payments up -d --build --wait payments-mock
docker compose ps payments-mock
docker compose --profile payments stop payments-mock
```

| Variable | Purpose |
| --- | --- |
| `PAYMENTS_MOCK_HOST_PORT` | Loopback host port, default `18011`. |
| `PAYMENTS_MOCK_PUBLIC_URL` | Browser-reachable base used in `init_point` links, default `http://127.0.0.1:18011`. Keep its port in sync. |
| `PAYMENTS_MOCK_WEBHOOK_SECRET` | Local stand-in for the application's secret signature, 32+ characters. The mock refuses placeholders. The future owner verifies webhooks with the same value. |
| `PAYMENTS_MOCK_NOTIFICATION_URL` | Optional application-level webhook URL using Compose DNS, for example `http://users:8000/...`. Blank disables delivery unless a preference sets its own `notification_url`. |

Containers reach the mock at `http://payments-mock:8000`; host tools use
`http://127.0.0.1:18011`. These variables configure only the mock: no service receives
them until its owner maps them explicitly.

### Contract

Provider routes require `Authorization: Bearer <token>`. The mock accepts any value,
so use a placeholder such as `TEST-local-mock`, never a real token. Errors use Mercado
Pago's shape: `{"message", "error", "status", "cause"}`.

| Route | Behavior |
| --- | --- |
| `POST /checkout/preferences` | Requires `items[]` with `title`, positive integer `quantity` and positive `unit_price`. Optional `currency_id` (default `ARS`), `external_reference`, `notification_url` and `back_urls.{success,pending,failure}`. Returns `201` with `id` (`<collector>-<uuid>`) and `init_point`/`sandbox_init_point`. |
| `GET /checkout/preferences/{id}` | Returns the stored preference. |
| `GET /checkout/v1/redirect?pref_id=…` | Browser checkout page with **Approve (APRO)**, **Leave pending (CONT)** and **Reject (OTHE)**. Each click creates a new payment. |
| `GET /v1/payments/{id}` | Returns `id` (number), `status`, `status_detail`, `transaction_amount`, `currency_id`, `external_reference`, `date_approved` and related fields. Outcomes map to `approved/accredited`, `in_process/pending_contingency` and `rejected/cc_rejected_other_reason`. |
| `POST /preapproval` | Requires `reason`, `payer_email`, `back_url` and `auto_recurring` with positive integer `frequency`, `frequency_type` `days` or `months`, and positive `transaction_amount`. Creates a `pending` subscription with a 32-hex `id` and an `init_point`. Card-token creation is not simulated. |
| `GET /subscriptions/checkout?preapproval_id=…` | Browser consent page; **Authorize** sets `authorized`, increments `version` and sets `next_payment_date`. |
| `GET /preapproval/{id}` | Returns the stored subscription. |
| `PUT /preapproval/{id}` | Accepts only `{"status": "cancelled"}`. Repeating it returns the same record without a new version or webhook. |
| `POST /mock/payments/{id}/notifications` | Mock-only: redelivers a `payment.updated` webhook to test duplicate handling. |
| `POST /mock/preapproval/{id}/notifications` | Mock-only: redelivers a `subscription_preapproval` webhook. |
| `GET /healthz` | Liveness for Compose. |

After a checkout or consent click the browser is redirected with `303` to the matching
back URL. Checkout redirects add `payment_id`, `status`, `external_reference`,
`preference_id`, `collection_id`, `collection_status`, `payment_type` and `site_id`;
subscription redirects add `preapproval_id`. Without a back URL a small result page is
shown instead.

### Webhooks

After storing a change, the mock POSTs in the background to the preference's
`notification_url`, or else to `PAYMENTS_MOCK_NOTIFICATION_URL`. Subscriptions use
only the application-level URL, as in Mercado Pago. The target receives
`?data.id=<id>&type=<topic>` and a body such as:

```json
{"id": 123, "live_mode": false, "type": "payment", "date_created": "…",
 "user_id": 100200300, "api_version": "v1", "action": "payment.created",
 "data": {"id": "1000000001"}}
```

Each attempt carries a new `x-request-id` and `x-signature: ts=<ms>,v1=<hex>`, where
`v1` is the HMAC-SHA256 of `id:<data.id lowercased>;request-id:<x-request-id>;ts:<ts>;`
keyed with the webhook secret, following Mercado Pago's documented manifest. The mock
sends `ts` in milliseconds as the guide describes; its example header shows seconds,
so do not hard-code either unit in freshness checks without confirming against the
sandbox. A consumer must:

- compare the signature in constant time and reject mismatches;
- answer `200` or `201` quickly; the mock retries non-success responses twice;
- fetch `/v1/payments/{id}` or `/preapproval/{id}` and decide from that state, because
  the body carries no status and the same event may arrive more than once.

Subscription `action` values are not documented by Mercado Pago; the mock sends
`updated`.

### Walkthrough

```bash
base=http://127.0.0.1:18011
auth='Authorization: Bearer TEST-local-mock'
curl -s -H "$auth" -H 'Content-Type: application/json' "$base/checkout/preferences" \
  -d '{"items":[{"title":"500 points","quantity":1,"unit_price":1500}],"external_reference":"order-1"}'
```

Open the returned `init_point` in a browser and click **Approve (APRO)**, or submit
the same form from a shell with `curl -s -d outcome=approved "$base/mock/checkout/<preference id>"`.
Then read the payment named by the redirect's `payment_id` (the first one after a
restart is `1000000001`) with `curl -s -H "$auth" "$base/v1/payments/1000000001"`.

### Limits

The mock keeps state in memory, so a restart forgets every record. It never contacts
Mercado Pago, approximates a month as 30 days, accepts HTTP notification URLs for
Compose DNS, and does not simulate renewal charges, `subscription_authorized_payment`
events, refunds, chargebacks, plans, Checkout API/Bricks card tokens or provider
outages. Validate the final integration once against the real sandbox.

When an owner integrates, it should read the provider base URL from configuration
(default `https://api.mercadopago.com`, `http://payments-mock:8000` locally) and its
webhook secret from a runtime secret, then remove the `payments` profile in the same
change so the stack starts its dependency.
