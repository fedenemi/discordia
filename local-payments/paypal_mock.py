"""Imitate the PayPal REST endpoints Discordia needs for USD payments, for Compose only.

Discordia bills users outside Argentina in USD through PayPal (see ADR 0007). The real
sandbox needs internet access, a developer account and a public HTTPS webhook URL, so
this process stands in for it during local development:

* OAuth: ``POST /v1/oauth2/token`` exchanges the configured client ID and secret for a
  short-lived bearer token; every other API route requires such a token.
* Orders v2: ``POST /v2/checkout/orders`` returns an ``approve``/``payer-action`` link
  to a local page where the buyer approves or cancels and the developer chooses
  whether the later capture completes, stays pending or is declined.
  ``POST /v2/checkout/orders/{id}/capture`` performs the capture.
* Subscriptions v1: products, plans and subscriptions, a local approval page that
  activates the subscription, and ``POST /v1/billing/subscriptions/{id}/cancel``.
* Webhooks: events are POSTed to the configured URL with PayPal's transmission
  headers. ``PayPal-Request-Id`` makes creates and captures safe to retry.

Real PayPal signs webhooks with an RSA certificate. The mock signs with an HMAC key
generated at startup instead, because certificate handling would need third-party
libraries. Its signature is therefore opaque and verifiable only through
``POST /v1/notifications/verify-webhook-signature``, the postback API PayPal also
offers. State lives in memory and is lost on restart. The mock never contacts PayPal
and does not simulate trial cycles, renewal charges, refunds, disputes, card fields,
authorize intent, multiple purchase units or provider outages.
"""

import base64
import copy
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import string
import threading
import time
import zlib
from datetime import datetime, timedelta, timezone
from functools import partial
from urllib.parse import parse_qs
from uuid import uuid4

from mock_common import (
    MockError,
    MockHandler,
    WebhookSender,
    http_url,
    positive_integer,
    serve,
    text,
    with_query,
)

ALPHANUMERIC = string.ascii_uppercase + string.digits
TOKEN_SECONDS = 32400
AUTH_ALGO = "LOCAL-MOCK-HMAC-SHA256"
MONEY_VALUE = re.compile(r"\A\d{1,10}(\.\d{1,2})?\Z")
# The buyer page records which capture result the developer wants to exercise.
CAPTURE_OUTCOMES = {
    "completed": ("COMPLETED", "PAYMENT.CAPTURE.COMPLETED"),
    "pending": ("PENDING", "PAYMENT.CAPTURE.PENDING"),
    "declined": ("DECLINED", "PAYMENT.CAPTURE.DECLINED"),
}
# Billing periods are approximate: months are 30 days and years 365 in this mock.
INTERVAL_DAYS = {"DAY": 1, "WEEK": 7, "MONTH": 30, "YEAR": 365}
INTERVAL_LIMITS = {"DAY": 365, "WEEK": 52, "MONTH": 12, "YEAR": 1}
RESOURCES = {
    "/v2/checkout/orders/": "order",
    "/v1/catalogs/products/": "product",
    "/v1/billing/plans/": "plan",
    "/v1/billing/subscriptions/": "subscription",
    "/v1/notifications/webhooks-events/": "event",
}
ERROR_NAMES = {400: "INVALID_REQUEST", 404: "RESOURCE_NOT_FOUND", 413: "INVALID_REQUEST"}
IDENTITY_ERRORS = {"invalid_client", "invalid_token", "unsupported_grant_type"}
UNPROCESSABLE = "The requested action could not be performed, semantically incorrect, or failed business validation."


def now() -> str:
    """Return PayPal-style UTC timestamps."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def identifier(prefix: str, length: int) -> str:
    """Generate an uppercase alphanumeric ID in the provider's documented shape."""
    return prefix + "".join(secrets.choice(ALPHANUMERIC) for _ in range(length))


def money(value: object, field: str) -> dict:
    """Validate a PayPal money object: ISO currency and a positive decimal string."""
    if not isinstance(value, dict):
        raise MockError(400, f"{field} must be an object")
    currency, amount = value.get("currency_code"), value.get("value")
    if not isinstance(currency, str) or not re.fullmatch(r"[A-Z]{3}", currency):
        raise MockError(400, f"{field}.currency_code must be a three-letter code")
    if not isinstance(amount, str) or not MONEY_VALUE.fullmatch(amount) or float(amount) <= 0:
        raise MockError(400, f"{field}.value must be a positive decimal string")
    return {"currency_code": currency, "value": amount}


def canonical(event: dict) -> bytes:
    """Serialize an event deterministically so a re-serialized copy still verifies."""
    return json.dumps(event, sort_keys=True, separators=(",", ":")).encode()


def unprocessable(issue: str, description: str) -> MockError:
    """Build the documented 422 business-rule error with one detail issue."""
    return MockError(422, description, code="UNPROCESSABLE_ENTITY", issue=issue)


class Webhooks:
    """Sign webhook deliveries and answer PayPal's signature-verification postback.

    The signed message follows PayPal's documented layout,
    ``<transmission id>|<transmission time>|<webhook id>|<crc32 of body>``, but uses an
    HMAC key that exists only inside this process. A consumer must therefore verify
    through ``verify-webhook-signature`` with the configured webhook ID; a forged or
    replayed body with altered content fails because its CRC no longer matches.
    """

    def __init__(self, public_url: str, webhook_id: str, webhook_url: str | None,
                 sender: WebhookSender | None = None) -> None:
        self.key = secrets.token_bytes(32)
        self.cert_url = f"{public_url}/mock/certs/webhook-signing"
        self.webhook_id = webhook_id
        self.webhook_url = webhook_url
        self.sender = sender or WebhookSender()

    def deliver(self, event: dict) -> None:
        """Queue a delivery; each attempt gets a fresh transmission ID and signature."""
        label = f"{event['event_type']} {event['id']}"
        self.sender.send(self.webhook_url, canonical(event), lambda: self._headers(event), label)

    def _headers(self, event: dict) -> dict:
        transmission_id, transmission_time = str(uuid4()), now()
        return {
            "PAYPAL-TRANSMISSION-ID": transmission_id,
            "PAYPAL-TRANSMISSION-TIME": transmission_time,
            "PAYPAL-TRANSMISSION-SIG": self._signature(transmission_id, transmission_time, event),
            "PAYPAL-CERT-URL": self.cert_url,
            "PAYPAL-AUTH-ALGO": AUTH_ALGO,
        }

    def _signature(self, transmission_id: str, transmission_time: str, event: dict) -> str:
        crc = zlib.crc32(canonical(event))
        message = f"{transmission_id}|{transmission_time}|{self.webhook_id}|{crc}"
        return base64.b64encode(hmac.new(self.key, message.encode(), hashlib.sha256).digest()).decode()

    def verify(self, body: dict) -> dict:
        """Return SUCCESS only for an unaltered event signed for the configured webhook."""
        fields = ("auth_algo", "cert_url", "transmission_id", "transmission_sig",
                  "transmission_time", "webhook_id")
        values = {name: text(body.get(name), name, required=True, limit=500) for name in fields}
        event = body.get("webhook_event")
        if not isinstance(event, dict):
            raise MockError(400, "webhook_event must be an object")
        expected = self._signature(values["transmission_id"], values["transmission_time"], event)
        valid = (
            values["auth_algo"] == AUTH_ALGO
            and values["cert_url"] == self.cert_url
            and hmac.compare_digest(values["webhook_id"], self.webhook_id)
            and hmac.compare_digest(values["transmission_sig"], expected)
        )
        return {"verification_status": "SUCCESS" if valid else "FAILURE"}


class PayPalMock:
    """Own credentials, tokens, provider records and every state transition.

    A re-entrant lock serializes transitions and the ``PayPal-Request-Id`` table, so a
    retried create or capture cannot run twice concurrently. Readers receive deep
    copies. Events are stored and queued after the transition, so a consumer that
    reacts to a webhook immediately reads the new state.
    """

    def __init__(self, public_url: str, client_id: str, client_secret: str, webhooks: Webhooks) -> None:
        self.public_url = public_url.rstrip("/")
        self.client_id = client_id
        self.client_secret = client_secret
        self.webhooks = webhooks
        self.lock = threading.RLock()
        self.records: dict[str, dict[str, dict]] = {kind: {} for kind in RESOURCES.values()}
        # Values a real GET does not return stay outside the provider-shaped records.
        self.tokens: dict[str, float] = {}
        self.redirects: dict[str, tuple[str | None, str | None]] = {}
        self.capture_outcomes: dict[str, str] = {}
        self.approval_tokens: dict[str, str] = {}
        self.requests: dict[tuple[str, str], str] = {}

    def issue_token(self, authorization: str, grant_type: str) -> dict:
        """Exchange the configured client credentials for a bearer token."""
        scheme, _, encoded = authorization.partition(" ")
        try:
            client_id, _, secret = base64.b64decode(encoded, validate=True).decode().partition(":")
        except ValueError:
            client_id, secret = "", ""
        if scheme != "Basic" or not (
            hmac.compare_digest(client_id, self.client_id)
            and hmac.compare_digest(secret, self.client_secret)
        ):
            raise MockError(401, "Client Authentication failed", code="invalid_client")
        if grant_type != "client_credentials":
            raise MockError(400, "Grant type is not supported", code="unsupported_grant_type")
        token = "A21AA" + secrets.token_urlsafe(40)
        with self.lock:
            self.tokens[token] = time.monotonic() + TOKEN_SECONDS
        return {
            "scope": "https://uri.paypal.com/services/payments/payment "
            "https://uri.paypal.com/services/subscriptions",
            "access_token": token,
            "token_type": "Bearer",
            "app_id": "APP-80W284485P519543T",
            "expires_in": TOKEN_SECONDS,
            "nonce": f"{now()}{secrets.token_hex(8)}",
        }

    def check_token(self, authorization: str) -> None:
        """Accept only unexpired tokens this process issued."""
        scheme, _, token = authorization.partition(" ")
        with self.lock:
            expiry = self.tokens.get(token)
        if scheme != "Bearer" or expiry is None or expiry < time.monotonic():
            raise MockError(401, "Token signature verification failed", code="invalid_token")

    def get(self, kind: str, resource_id: str | None) -> dict:
        """Return a deep copy of one stored record or a provider-style 404."""
        with self.lock:
            return copy.deepcopy(self._find(kind, resource_id))

    def _find(self, kind: str, resource_id: str | None) -> dict:
        record = self.records[kind].get(resource_id or "")
        if record is None:
            raise MockError(404, f"The specified {kind} does not exist.", code="RESOURCE_NOT_FOUND")
        return record

    def idempotent(self, kind: str, request_id: str | None, create, operation: str = "") -> tuple[int, dict]:
        """Apply ``PayPal-Request-Id``: a repeated ID returns the latest state, unrepeated.

        Keys are scoped per operation, as PayPal scopes them per API call type. Without
        the header a retried create makes a second resource and a retried capture gets
        ``ORDER_ALREADY_CAPTURED``, as with PayPal, which is why owners should send one
        stable request ID per business action.
        """
        key = (operation or kind, request_id or "")
        with self.lock:
            existing = self.requests.get(key)
            if request_id and existing:
                return 200, self.get(kind, existing)
            record = create()
            if request_id:
                self.requests[key] = record["id"]
            return 201, copy.deepcopy(record)

    def publish(self, event_type: str, resource_type: str, resource: dict, summary: str) -> None:
        """Store one event and queue its delivery to the configured webhook URL."""
        event_id = f"WH-{identifier('', 17)}-{identifier('', 17)}"
        with self.lock:
            event = {
                "id": event_id,
                "event_version": "1.0",
                "create_time": now(),
                "resource_type": resource_type,
                "resource_version": "2.0",
                "event_type": event_type,
                "summary": summary,
                "resource": copy.deepcopy(resource),
                "links": [{"href": f"{self.public_url}/v1/notifications/webhooks-events/{event_id}",
                           "rel": "self", "method": "GET"}],
            }
            self.records["event"][event_id] = event
            delivered = copy.deepcopy(event)
        self.webhooks.deliver(delivered)

    def resend(self, event_id: str) -> None:
        """Redeliver a stored event with its original ID to test deduplication."""
        self.webhooks.deliver(self.get("event", event_id))

    def create_order(self, body: dict) -> dict:
        """Create a CAPTURE order whose approval link opens the local buyer page."""
        if body.get("intent") != "CAPTURE":
            raise MockError(400, "the local mock supports only intent CAPTURE")
        units = body.get("purchase_units")
        if not isinstance(units, list) or len(units) != 1 or not isinstance(units[0], dict):
            raise MockError(400, "the local mock supports exactly one purchase_units entry")
        wallet = (body.get("payment_source") or {}).get("paypal")
        context = (wallet or {}).get("experience_context") or body.get("application_context") or {}
        order_id = identifier("", 17)
        approve_rel = "payer-action" if wallet is not None else "approve"
        order = {
            "id": order_id,
            "intent": "CAPTURE",
            "status": "PAYER_ACTION_REQUIRED" if wallet is not None else "CREATED",
            "purchase_units": [self._purchase_unit(units[0])],
            "create_time": now(),
            "links": [
                {"href": f"{self.public_url}/v2/checkout/orders/{order_id}", "rel": "self", "method": "GET"},
                {"href": f"{self.public_url}/checkoutnow?token={order_id}", "rel": approve_rel, "method": "GET"},
                {"href": f"{self.public_url}/v2/checkout/orders/{order_id}/capture", "rel": "capture", "method": "POST"},
            ],
        }
        redirects = (http_url(context.get("return_url"), "return_url"),
                     http_url(context.get("cancel_url"), "cancel_url"))
        with self.lock:
            self.records["order"][order_id] = order
            self.redirects[order_id] = redirects
        return order

    @staticmethod
    def _purchase_unit(unit: dict) -> dict:
        description = unit.get("description") or ""
        if not isinstance(description, str):
            raise MockError(400, "purchase_units[0].description must be a string")
        return {
            "reference_id": text(unit.get("reference_id"), "reference_id") or "default",
            "amount": money(unit.get("amount"), "purchase_units[0].amount"),
            "custom_id": text(unit.get("custom_id"), "custom_id", limit=255),
            "invoice_id": text(unit.get("invoice_id"), "invoice_id", limit=127),
            "description": description[:127],
            "payee": {"merchant_id": "LOCALMOCKMERCH", "email_address": "sb-merchant@business.example.com"},
        }

    def approve_order(self, order_id: str, outcome: str) -> str | None:
        """Approve or cancel on the buyer's behalf and return the redirect, if any."""
        if outcome != "cancel" and outcome not in CAPTURE_OUTCOMES:
            raise MockError(400, "outcome must be completed, pending, declined or cancel")
        with self.lock:
            order = self._find("order", order_id)
            return_url, cancel_url = self.redirects[order_id]
            if order["status"] not in ("CREATED", "PAYER_ACTION_REQUIRED"):
                raise MockError(400, "the order is no longer waiting for the buyer")
            if outcome == "cancel":
                return with_query(cancel_url, {"token": order_id}) if cancel_url else None
            payer_id = identifier("", 13)
            order.update(
                status="APPROVED",
                update_time=now(),
                payer={"payer_id": payer_id, "email_address": "sb-buyer@personal.example.com",
                       "name": {"given_name": "Sandbox", "surname": "Buyer"}},
            )
            self.capture_outcomes[order_id] = outcome
        self.publish("CHECKOUT.ORDER.APPROVED", "checkout-order", order, "An order has been approved by buyer")
        return with_query(return_url, {"token": order_id, "PayerID": payer_id}) if return_url else None

    def capture_order(self, order_id: str) -> dict:
        """Capture an approved order once, with the result chosen on the buyer page.

        The order becomes COMPLETED even when the capture is PENDING or DECLINED, so
        owners must grant only when ``payments.captures[0].status`` is COMPLETED.
        """
        with self.lock:
            order = self._find("order", order_id)
            if order["status"] == "COMPLETED":
                raise unprocessable("ORDER_ALREADY_CAPTURED", "Order already captured.")
            if order["status"] != "APPROVED":
                raise unprocessable("ORDER_NOT_APPROVED", "Payer has not yet approved the Order for payment.")
            status, event_type = CAPTURE_OUTCOMES[self.capture_outcomes[order_id]]
            unit = order["purchase_units"][0]
            capture = {
                "id": identifier("", 17),
                "status": status,
                "amount": unit["amount"],
                "final_capture": True,
                "custom_id": unit["custom_id"],
                "invoice_id": unit["invoice_id"],
                "create_time": now(),
                "update_time": now(),
                "supplementary_data": {"related_ids": {"order_id": order_id}},
            }
            if status == "PENDING":
                capture["status_details"] = {"reason": "PENDING_REVIEW"}
            unit["payments"] = {"captures": [capture]}
            order.update(status="COMPLETED", update_time=now())
        self.publish(event_type, "capture", capture, f"Payment capture {status.lower()}")
        return order

    def create_product(self, body: dict) -> dict:
        """Create a catalog product that plans can reference."""
        product_type = body.get("type")
        if product_type not in ("PHYSICAL", "DIGITAL", "SERVICE"):
            raise MockError(400, "type must be PHYSICAL, DIGITAL or SERVICE")
        product_id = identifier("PROD-", 17)
        product = {
            "id": product_id,
            "name": text(body.get("name"), "name", required=True, limit=127),
            "description": text(body.get("description"), "description"),
            "type": product_type,
            "create_time": now(),
            "links": [{"href": f"{self.public_url}/v1/catalogs/products/{product_id}", "rel": "self", "method": "GET"}],
        }
        with self.lock:
            self.records["product"][product_id] = product
        return product

    def create_plan(self, body: dict) -> dict:
        """Create an ACTIVE plan with exactly one regular billing cycle.

        Trial cycles and inactive plans are not simulated; both are rejected rather
        than silently ignored so a consumer does not believe they were applied.
        """
        with self.lock:
            self._find("product", body.get("product_id"))
        if body.get("status", "ACTIVE") != "ACTIVE":
            raise MockError(400, "the local mock creates only ACTIVE plans")
        cycles = body.get("billing_cycles")
        if not isinstance(cycles, list) or len(cycles) != 1 or not isinstance(cycles[0], dict):
            raise MockError(400, "the local mock supports exactly one REGULAR billing cycle")
        preferences = body.get("payment_preferences")
        if not isinstance(preferences, dict):
            raise MockError(400, "payment_preferences must be an object")
        plan_id = identifier("P-", 24)
        plan = {
            "id": plan_id,
            "product_id": body["product_id"],
            "name": text(body.get("name"), "name", required=True, limit=127),
            "status": "ACTIVE",
            "description": text(body.get("description"), "description", limit=127),
            "billing_cycles": [self._billing_cycle(cycles[0])],
            "payment_preferences": {
                "auto_bill_outstanding": preferences.get("auto_bill_outstanding", True) is True,
                "setup_fee_failure_action": preferences.get("setup_fee_failure_action", "CANCEL"),
                "payment_failure_threshold": preferences.get("payment_failure_threshold", 0),
            },
            "create_time": now(),
            "links": [{"href": f"{self.public_url}/v1/billing/plans/{plan_id}", "rel": "self", "method": "GET"}],
        }
        with self.lock:
            self.records["plan"][plan_id] = plan
        return plan

    @staticmethod
    def _billing_cycle(cycle: dict) -> dict:
        frequency = cycle.get("frequency")
        if cycle.get("tenure_type") != "REGULAR" or cycle.get("sequence") != 1:
            raise MockError(400, "the billing cycle must be REGULAR with sequence 1")
        if not isinstance(frequency, dict) or frequency.get("interval_unit") not in INTERVAL_LIMITS:
            raise MockError(400, "frequency.interval_unit must be DAY, WEEK, MONTH or YEAR")
        unit = frequency["interval_unit"]
        count = positive_integer(frequency.get("interval_count", 1), "interval_count", INTERVAL_LIMITS[unit])
        total = cycle.get("total_cycles", 1)
        if isinstance(total, bool) or not isinstance(total, int) or not 0 <= total <= 999:
            raise MockError(400, "total_cycles must be an integer from 0 to 999")
        price = money((cycle.get("pricing_scheme") or {}).get("fixed_price"), "pricing_scheme.fixed_price")
        return {
            "frequency": {"interval_unit": unit, "interval_count": count},
            "tenure_type": "REGULAR",
            "sequence": 1,
            "total_cycles": total,
            "pricing_scheme": {"fixed_price": price},
        }

    def create_subscription(self, body: dict) -> dict:
        """Create an APPROVAL_PENDING subscription whose approve link opens the local page."""
        with self.lock:
            self._find("plan", body.get("plan_id"))
        context = body.get("application_context") or {}
        subscriber = body.get("subscriber") or {}
        if not isinstance(context, dict) or not isinstance(subscriber, dict):
            raise MockError(400, "application_context and subscriber must be objects")
        subscription_id, approval_token = identifier("I-", 12), identifier("BA-", 17)
        base = f"{self.public_url}/v1/billing/subscriptions/{subscription_id}"
        subscription = {
            "id": subscription_id,
            "plan_id": body["plan_id"],
            "status": "APPROVAL_PENDING",
            "status_update_time": now(),
            "custom_id": text(body.get("custom_id"), "custom_id", limit=127),
            "quantity": "1",
            "subscriber": {"email_address": text(subscriber.get("email_address"), "email_address", limit=254)},
            "create_time": now(),
            "links": [
                {"href": f"{self.public_url}/webapps/billing/subscriptions?ba_token={approval_token}",
                 "rel": "approve", "method": "GET"},
                {"href": base, "rel": "edit", "method": "PATCH"},
                {"href": base, "rel": "self", "method": "GET"},
            ],
        }
        redirects = (http_url(context.get("return_url"), "return_url"),
                     http_url(context.get("cancel_url"), "cancel_url"))
        with self.lock:
            self.records["subscription"][subscription_id] = subscription
            self.redirects[subscription_id] = redirects
            self.approval_tokens[approval_token] = subscription_id
        self.publish("BILLING.SUBSCRIPTION.CREATED", "subscription", subscription, "Subscription created")
        return subscription

    def subscription_for_token(self, approval_token: str | None) -> tuple[dict, dict]:
        """Resolve the approval page token to the subscription and its plan."""
        with self.lock:
            subscription = self.get("subscription", self.approval_tokens.get(approval_token or ""))
            return subscription, self.get("plan", subscription["plan_id"])

    def approve_subscription(self, subscription_id: str, outcome: str) -> str | None:
        """Activate (or abandon) a pending subscription and return the buyer redirect.

        Activation records the first cycle as paid. PayPal's separate payment events
        for each cycle are not simulated, so owners should rely on the subscription
        status and ``billing_info`` they read back.
        """
        if outcome not in ("approve", "cancel"):
            raise MockError(400, "outcome must be approve or cancel")
        with self.lock:
            subscription = self._find("subscription", subscription_id)
            if subscription["status"] != "APPROVAL_PENDING":
                raise MockError(400, "the subscription is no longer waiting for approval")
            return_url, cancel_url = self.redirects[subscription_id]
            token = next(key for key, value in self.approval_tokens.items() if value == subscription_id)
            query = {"subscription_id": subscription_id, "ba_token": token}
            if outcome == "cancel":
                return with_query(cancel_url, query) if cancel_url else None
            cycle = self.records["plan"][subscription["plan_id"]]["billing_cycles"][0]
            subscription.update(
                status="ACTIVE",
                status_update_time=now(),
                start_time=now(),
                billing_info=self._billing_info(cycle),
            )
            subscription["subscriber"]["payer_id"] = identifier("", 13)
        self.publish("BILLING.SUBSCRIPTION.ACTIVATED", "subscription", subscription, "Subscription activated")
        return with_query(return_url, query) if return_url else None

    @staticmethod
    def _billing_info(cycle: dict) -> dict:
        frequency, price = cycle["frequency"], cycle["pricing_scheme"]["fixed_price"]
        days = frequency["interval_count"] * INTERVAL_DAYS[frequency["interval_unit"]]
        next_billing = datetime.now(timezone.utc) + timedelta(days=days)
        total = cycle["total_cycles"]
        return {
            "outstanding_balance": {"currency_code": price["currency_code"], "value": "0.00"},
            "cycle_executions": [{
                "tenure_type": "REGULAR",
                "sequence": 1,
                "cycles_completed": 1,
                "cycles_remaining": max(total - 1, 0),
                "total_cycles": total,
            }],
            "last_payment": {"amount": dict(price), "time": now()},
            "next_billing_time": next_billing.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "failed_payments_count": 0,
        }

    def cancel_subscription(self, subscription_id: str, body: dict) -> None:
        """Cancel an ACTIVE or SUSPENDED subscription; any other state is a 422.

        A repeated cancellation is rejected like PayPal does, so owners must treat
        ``SUBSCRIPTION_STATUS_INVALID`` on an already-cancelled subscription as done.
        """
        reason = text(body.get("reason"), "reason", required=True, limit=128)
        with self.lock:
            subscription = self._find("subscription", subscription_id)
            if subscription["status"] not in ("ACTIVE", "SUSPENDED"):
                raise unprocessable(
                    "SUBSCRIPTION_STATUS_INVALID",
                    "Invalid subscription status for cancel action; subscription status should be active or suspended.",
                )
            subscription.update(status="CANCELLED", status_change_note=reason, status_update_time=now())
            subscription.get("billing_info", {}).pop("next_billing_time", None)
        self.publish("BILLING.SUBSCRIPTION.CANCELLED", "subscription", subscription, "Subscription cancelled")


def order_page(order: dict) -> str:
    """Render the buyer approval stand-in with one button per capture outcome."""
    unit = order["purchase_units"][0]
    action = f"/mock/checkout/{html.escape(order['id'])}"
    buttons = "".join(
        f'<button name="outcome" value="{outcome}">{label}</button> '
        for outcome, label in (
            ("completed", "Pay (capture completes)"),
            ("pending", "Pay (capture pending)"),
            ("declined", "Pay (capture declined)"),
            ("cancel", "Cancel and return"),
        )
    )
    waiting = order["status"] in ("CREATED", "PAYER_ACTION_REQUIRED")
    form = f'<form method="post" action="{action}">{buttons}</form>' if waiting else ""
    return (
        "<h1>PayPal local mock — checkout</h1>"
        f"<p>{html.escape(unit['description'] or unit['reference_id'])}</p>"
        f"<p>{html.escape(unit['amount']['currency_code'])} {html.escape(unit['amount']['value'])}</p>"
        f"<p>Status: {order['status']}</p>{form}"
    )


def subscription_page(subscription: dict, plan: dict) -> str:
    """Render the subscription approval stand-in for a pending subscription."""
    cycle = plan["billing_cycles"][0]
    price = cycle["pricing_scheme"]["fixed_price"]
    action = f"/mock/subscriptions/{html.escape(subscription['id'])}"
    buttons = (
        '<button name="outcome" value="approve">Agree and subscribe</button> '
        '<button name="outcome" value="cancel">Cancel and return</button>'
    )
    waiting = subscription["status"] == "APPROVAL_PENDING"
    form = f'<form method="post" action="{action}">{buttons}</form>' if waiting else ""
    return (
        "<h1>PayPal local mock — subscription</h1>"
        f"<p>{html.escape(plan['name'])}</p>"
        f"<p>{html.escape(price['currency_code'])} {html.escape(price['value'])} every "
        f"{cycle['frequency']['interval_count']} {cycle['frequency']['interval_unit'].lower()}</p>"
        f"<p>Status: {subscription['status']}</p>{form}"
    )


def resource_route(path: str, suffix: str = "") -> tuple[str, str]:
    """Map ``/<collection>/<id><suffix>`` paths to a record kind and identifier."""
    for prefix, kind in RESOURCES.items():
        resource_id = path.removeprefix(prefix).removesuffix(suffix)
        if path.startswith(prefix) and path.endswith(suffix) and resource_id and "/" not in resource_id:
            return kind, resource_id
    raise MockError(404, "The requested resource was not found.")


class Handler(MockHandler):
    """Route PayPal API calls, buyer approval pages and mock-only controls.

    API routes require a token from ``/v1/oauth2/token``. Buyer pages and ``/mock/``
    controls need none, since they stand in for the PayPal-hosted buyer experience and
    for test tooling.
    """

    server_version = "DiscordiaPayPalMock/1"

    def error_payload(self, error: MockError) -> dict:
        if error.code in IDENTITY_ERRORS:
            return {"error": error.code, "error_description": error.message}
        details = [{"issue": error.issue, "description": error.message}] if error.issue else []
        return {
            "name": error.code or ERROR_NAMES.get(error.status, "INVALID_REQUEST"),
            "message": UNPROCESSABLE if error.issue else error.message,
            "debug_id": secrets.token_hex(7),
            "details": details,
            "links": [],
        }

    def route_get(self, url) -> None:
        mock = self.server.mock
        query = {name: values[0] for name, values in parse_qs(url.query).items()}
        if url.path == "/healthz":
            self.send_json(200, {"status": "ok"})
        elif url.path == "/checkoutnow":
            self.send_page(200, order_page(mock.get("order", query.get("token"))))
        elif url.path == "/webapps/billing/subscriptions":
            self.send_page(200, subscription_page(*mock.subscription_for_token(query.get("ba_token"))))
        else:
            mock.check_token(self.headers.get("Authorization", ""))
            self.send_json(200, mock.get(*resource_route(url.path)))

    def route_post(self, url) -> None:
        mock = self.server.mock
        if url.path.startswith("/mock/"):
            self._control(url.path)
        elif url.path == "/v1/oauth2/token":
            grant_type = self.form_value("grant_type")
            self.send_json(200, mock.issue_token(self.headers.get("Authorization", ""), grant_type))
        else:
            mock.check_token(self.headers.get("Authorization", ""))
            self._api_post(url.path)

    def _api_post(self, path: str) -> None:
        mock = self.server.mock
        request_id = self.headers.get("PayPal-Request-Id")
        creates = {
            "/v2/checkout/orders": ("order", mock.create_order),
            "/v1/catalogs/products": ("product", mock.create_product),
            "/v1/billing/plans": ("plan", mock.create_plan),
            "/v1/billing/subscriptions": ("subscription", mock.create_subscription),
        }
        if path in creates:
            kind, create = creates[path]
            self.send_json(*mock.idempotent(kind, request_id, partial(create, self.json_body())))
        elif path == "/v1/notifications/verify-webhook-signature":
            self.send_json(200, mock.webhooks.verify(self.json_body()))
        elif path.endswith("/capture"):
            _, order_id = resource_route(path, "/capture")
            self.json_body(required=False)
            capture = partial(mock.capture_order, order_id)
            self.send_json(*mock.idempotent("order", request_id, capture, operation=f"capture {order_id}"))
        elif path.endswith("/cancel"):
            _, subscription_id = resource_route(path, "/cancel")
            mock.cancel_subscription(subscription_id, self.json_body())
            self.send_empty(204)
        else:
            raise MockError(404, "The requested resource was not found.")

    def _control(self, path: str) -> None:
        """Serve buyer decisions and event redelivery that only exist locally."""
        mock = self.server.mock
        parts = path.removeprefix("/mock/").split("/")
        if len(parts) == 2 and parts[0] in ("checkout", "subscriptions"):
            outcome = self.form_value("outcome")
            if parts[0] == "checkout":
                redirect = mock.approve_order(parts[1], outcome)
            else:
                redirect = mock.approve_subscription(parts[1], outcome)
            if redirect:
                self.send_redirect(redirect)
            else:
                self.send_page(200, f"<p>Recorded: {html.escape(outcome)}</p>")
        elif len(parts) == 3 and parts[0] == "webhooks-events" and parts[2] == "resend":
            mock.resend(parts[1])
            self.send_json(202, {"status": "queued"})
        else:
            raise MockError(404, "The requested resource was not found.")


def configure(environment: dict) -> PayPalMock:
    """Build the mock from environment values, refusing unusable configuration.

    The client secret gates token issuance like a PayPal REST app secret, so short or
    placeholder values are rejected. The client ID and webhook ID are identifiers, not
    secrets, but consumers must send the same values the mock was started with.
    """
    secret = environment.get("PAYPAL_MOCK_CLIENT_SECRET", "")
    if len(secret) < 32 or secret.startswith("replace-with-"):
        raise SystemExit("PAYPAL_MOCK_CLIENT_SECRET must be a generated value of 32+ characters")
    client_id = environment.get("PAYPAL_MOCK_CLIENT_ID", "")
    webhook_id = environment.get("PAYPAL_MOCK_WEBHOOK_ID", "")
    if not client_id or not webhook_id:
        raise SystemExit("PAYPAL_MOCK_CLIENT_ID and PAYPAL_MOCK_WEBHOOK_ID are required")
    try:
        public_url = http_url(environment.get("PAYPAL_MOCK_PUBLIC_URL"), "PAYPAL_MOCK_PUBLIC_URL", required=True)
        webhook_url = http_url(environment.get("PAYPAL_MOCK_WEBHOOK_URL"), "PAYPAL_MOCK_WEBHOOK_URL")
    except MockError as error:
        raise SystemExit(error.message) from error
    webhooks = Webhooks(public_url.rstrip("/"), webhook_id, webhook_url)
    return PayPalMock(public_url, client_id, secret, webhooks)


if __name__ == "__main__":
    serve(Handler, configure(dict(os.environ)))
