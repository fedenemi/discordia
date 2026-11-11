"""Imitate the Mercado Pago endpoints Discordia needs for ARS payments, for Compose only.

Discordia bills Argentine users through Mercado Pago (see ADR 0007). Testing against
the real sandbox needs internet access, a developer account and a public HTTPS
webhook URL, so this process stands in for the provider during local development:

* Checkout Pro: ``POST /checkout/preferences`` returns an ``init_point`` that opens a
  local checkout page where a developer approves, leaves pending or rejects the
  payment. ``GET /v1/payments/{id}`` returns the result.
* Subscriptions without a plan: ``POST /preapproval`` returns an ``init_point`` where
  the payer authorizes it. ``GET`` and ``PUT /preapproval/{id}`` read and cancel it.
* Webhooks: each state change is POSTed to the notification URL with the documented
  ``x-signature`` HMAC-SHA256 header, so a consumer exercises its real verification
  code. Delivery is retried briefly and can be replayed to test duplicate handling.

State lives in memory on purpose: a restart forgets every record, which suits a
disposable development double and avoids pretending to be a durable ledger. The mock
never contacts Mercado Pago and accepts any bearer token; real credentials must never
be configured here. It does not simulate recurring renewal charges, refunds,
chargebacks, card tokenization, plans or provider outages. Field names follow the
public API reference; IDs are synthetic.
"""

import hashlib
import hmac
import html
import json
import os
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs
from uuid import uuid4

from mock_common import (
    MockError,
    MockHandler,
    WebhookSender,
    http_url,
    positive_integer,
    positive_number,
    serve,
    text,
    with_query,
)

COLLECTOR_ID = 100200300
APPLICATION_ID = 1234567812345678
ARGENTINA = timezone(timedelta(hours=-3))
# Outcomes mirror the documented test cardholder names APRO, CONT and OTHE.
PAYMENT_OUTCOMES = {
    "approved": ("approved", "accredited", "success"),
    "pending": ("in_process", "pending_contingency", "pending"),
    "rejected": ("rejected", "cc_rejected_other_reason", "failure"),
}
# Billing periods are approximate: a month is 30 days in this mock.
FREQUENCY_DAYS = {"days": 1, "months": 30}
RESOURCES = {
    "/checkout/preferences/": "preference",
    "/v1/payments/": "payment",
    "/preapproval/": "preapproval",
}
ERROR_NAMES = {400: "bad_request", 401: "unauthorized", 404: "not_found", 413: "payload_too_large"}


def now() -> str:
    """Return provider-style ISO timestamps in Argentina time with milliseconds."""
    return datetime.now(ARGENTINA).isoformat(timespec="milliseconds")


def sign(secret: str, data_id: str, request_id: str, timestamp: str) -> str:
    """Compute the documented ``x-signature`` ``v1`` value for one notification.

    Mercado Pago signs ``id:<data.id>;request-id:<x-request-id>;ts:<ts>;`` with
    HMAC-SHA256 and the application's webhook secret, lowercasing alphanumeric
    ``data.id`` values. A matching signature proves only that the sender knows the
    secret; it does not prove the body is current, so consumers must still fetch the
    resource by ID before granting anything.
    """
    manifest = f"id:{data_id.lower()};request-id:{request_id};ts:{timestamp};"
    return hmac.new(secret.encode(), manifest.encode(), hashlib.sha256).hexdigest()


class Notifier:
    """Build Mercado Pago notifications and sign every delivery attempt freshly.

    The provider sends a new ``x-request-id`` per attempt, so each retry carries a new
    request ID and signature over the same body.
    """

    def __init__(self, secret: str, sender: WebhookSender | None = None) -> None:
        self.secret = secret
        self.sender = sender or WebhookSender()

    def send(self, url: str | None, topic: str, resource_id: str, action: str) -> None:
        """Queue one notification when an application or resource URL is configured."""
        if url is None:
            return
        body = json.dumps(
            {
                "id": secrets.randbelow(10**12),
                "live_mode": False,
                "type": topic,
                "date_created": now(),
                "user_id": COLLECTOR_ID,
                "api_version": "v1",
                "action": action,
                "data": {"id": resource_id},
            }
        ).encode()
        target = with_query(url, {"data.id": resource_id, "type": topic})
        self.sender.send(target, body, lambda: self._headers(resource_id), f"{topic} {resource_id}")

    def _headers(self, resource_id: str) -> dict:
        timestamp = str(int(time.time() * 1000))
        request_id = str(uuid4())
        signature = sign(self.secret, resource_id, request_id, timestamp)
        return {"x-request-id": request_id, "x-signature": f"ts={timestamp},v1={signature}"}


class MercadoPagoMock:
    """Own the in-memory provider records and every state transition.

    One lock serializes transitions so concurrent checkout clicks cannot reuse a
    payment ID and a subscription cannot be authorized and cancelled at once. Readers
    receive copies taken under the lock. Webhooks are queued after the transition is
    stored, so a consumer that reacts immediately reads the new state.
    """

    def __init__(self, public_url: str, notifier: Notifier, notification_url: str | None) -> None:
        self.public_url = public_url.rstrip("/")
        self.notifier = notifier
        self.notification_url = notification_url
        self.lock = threading.Lock()
        self.records: dict[str, dict[str, dict]] = {kind: {} for kind in RESOURCES.values()}
        # Webhook targets stay outside payment records so reads match the provider shape.
        self.payment_targets: dict[str, str | None] = {}
        self.next_payment_id = 1_000_000_001

    def get(self, kind: str, resource_id: str | None) -> dict:
        """Return a copy of one stored record or a provider-style 404."""
        with self.lock:
            return dict(self._find(kind, resource_id))

    def _find(self, kind: str, resource_id: str | None) -> dict:
        record = self.records[kind].get(resource_id or "")
        if record is None:
            raise MockError(404, f"{kind} not found")
        return record

    def create_preference(self, body: dict) -> dict:
        """Store a Checkout Pro preference whose init_point opens the local checkout."""
        back_urls = body.get("back_urls") or {}
        if not isinstance(back_urls, dict):
            raise MockError(400, "back_urls must be an object")
        preference_id = f"{COLLECTOR_ID}-{uuid4()}"
        init_point = f"{self.public_url}/checkout/v1/redirect?pref_id={preference_id}"
        preference = {
            "id": preference_id,
            "collector_id": COLLECTOR_ID,
            "client_id": str(APPLICATION_ID),
            "items": self._items(body.get("items")),
            "external_reference": text(body.get("external_reference"), "external_reference"),
            "notification_url": http_url(body.get("notification_url"), "notification_url"),
            "back_urls": {
                key: http_url(back_urls.get(key), f"back_urls.{key}") or ""
                for key in ("success", "pending", "failure")
            },
            "auto_return": text(body.get("auto_return"), "auto_return"),
            "date_created": now(),
            "init_point": init_point,
            "sandbox_init_point": init_point,
        }
        with self.lock:
            self.records["preference"][preference_id] = preference
        return dict(preference)

    @staticmethod
    def _items(value: object) -> list[dict]:
        if not isinstance(value, list) or not value:
            raise MockError(400, "items must be a non-empty array")
        items = []
        for index, item in enumerate(value):
            if not isinstance(item, dict):
                raise MockError(400, f"items[{index}] must be an object")
            items.append(
                {
                    "id": text(item.get("id"), f"items[{index}].id"),
                    "title": text(item.get("title"), f"items[{index}].title", required=True),
                    "quantity": positive_integer(item.get("quantity"), f"items[{index}].quantity"),
                    "unit_price": positive_number(
                        item.get("unit_price"), f"items[{index}].unit_price"
                    ),
                    "currency_id": text(item.get("currency_id"), "currency_id") or "ARS",
                }
            )
        return items

    def pay_preference(self, preference_id: str, outcome: str) -> tuple[dict, str | None]:
        """Record one checkout attempt; return the payment and the payer's back URL.

        Each submission creates a new payment, as a payer may retry a preference after
        a rejection. Owners must therefore correlate by ``external_reference`` and
        grant an order at most once, whatever the number of approved payments.
        """
        if outcome not in PAYMENT_OUTCOMES:
            raise MockError(400, "outcome must be approved, pending or rejected")
        with self.lock:
            preference = self._find("preference", preference_id)
            payment = self._new_payment(preference, outcome)
            payment_id = str(payment["id"])
            target = preference["notification_url"] or self.notification_url
            self.records["payment"][payment_id] = payment
            self.payment_targets[payment_id] = target
        self.notifier.send(target, "payment", payment_id, "payment.created")
        back_url = preference["back_urls"][PAYMENT_OUTCOMES[outcome][2]]
        if not back_url:
            return dict(payment), None
        redirect = {
            "collection_id": payment_id,
            "collection_status": payment["status"],
            "payment_id": payment_id,
            "status": payment["status"],
            "external_reference": preference["external_reference"],
            "payment_type": "credit_card",
            "preference_id": preference_id,
            "site_id": "MLA",
        }
        return dict(payment), with_query(back_url, redirect)

    def _new_payment(self, preference: dict, outcome: str) -> dict:
        status, detail, _ = PAYMENT_OUTCOMES[outcome]
        payment_id = self.next_payment_id
        self.next_payment_id += 1
        created = now()
        items = preference["items"]
        return {
            "id": payment_id,
            "date_created": created,
            "date_approved": created if status == "approved" else None,
            "date_last_updated": created,
            "status": status,
            "status_detail": detail,
            "currency_id": items[0]["currency_id"],
            "transaction_amount": round(sum(i["quantity"] * i["unit_price"] for i in items), 2),
            "description": items[0]["title"],
            "external_reference": preference["external_reference"],
            "payment_type_id": "credit_card",
            "collector_id": COLLECTOR_ID,
            "live_mode": False,
            "metadata": {},
        }

    def create_preapproval(self, body: dict) -> dict:
        """Store a pending subscription without plan whose init_point asks for consent.

        Card-token creation (``status: authorized`` with ``card_token_id``) belongs to
        Checkout API card capture and is not simulated, so only pending creation is
        accepted and the payer authorizes on the local checkout page.
        """
        recurring = body.get("auto_recurring")
        if not isinstance(recurring, dict):
            raise MockError(400, "auto_recurring must be an object")
        if recurring.get("frequency_type") not in FREQUENCY_DAYS:
            raise MockError(400, "auto_recurring.frequency_type must be days or months")
        if body.get("status", "pending") != "pending":
            raise MockError(400, "the local mock only creates pending preapprovals")
        payer_email = text(body.get("payer_email"), "payer_email", required=True)
        if "@" not in payer_email:
            raise MockError(400, "payer_email must be an email address")
        preapproval_id = uuid4().hex
        created = now()
        preapproval = {
            "id": preapproval_id,
            "version": 0,
            "application_id": APPLICATION_ID,
            "collector_id": COLLECTOR_ID,
            "reason": text(body.get("reason"), "reason", required=True),
            "external_reference": text(body.get("external_reference"), "external_reference"),
            "back_url": http_url(body.get("back_url"), "back_url", required=True),
            "init_point": f"{self.public_url}/subscriptions/checkout?preapproval_id={preapproval_id}",
            "auto_recurring": {
                "frequency": positive_integer(recurring.get("frequency"), "frequency"),
                "frequency_type": recurring["frequency_type"],
                "transaction_amount": positive_number(
                    recurring.get("transaction_amount"), "auto_recurring.transaction_amount"
                ),
                "currency_id": text(recurring.get("currency_id"), "currency_id") or "ARS",
            },
            "payer_email": payer_email,
            "status": "pending",
            "date_created": created,
            "last_modified": created,
            "next_payment_date": None,
        }
        with self.lock:
            self.records["preapproval"][preapproval_id] = preapproval
        return dict(preapproval)

    def authorize_preapproval(self, preapproval_id: str) -> str:
        """Authorize a pending subscription and return the payer's back URL.

        Subscriptions carry no per-resource notification URL, so only the configured
        application-level URL is notified, matching Mercado Pago's integration panel.
        """
        with self.lock:
            preapproval = self._find("preapproval", preapproval_id)
            if preapproval["status"] != "pending":
                raise MockError(400, "only pending preapprovals can be authorized")
            recurring = preapproval["auto_recurring"]
            days = recurring["frequency"] * FREQUENCY_DAYS[recurring["frequency_type"]]
            next_payment = datetime.now(ARGENTINA) + timedelta(days=days)
            preapproval.update(
                status="authorized",
                version=preapproval["version"] + 1,
                last_modified=now(),
                next_payment_date=next_payment.isoformat(timespec="milliseconds"),
            )
        self.notifier.send(self.notification_url, "subscription_preapproval", preapproval_id, "updated")
        return with_query(preapproval["back_url"], {"preapproval_id": preapproval_id})

    def update_preapproval(self, preapproval_id: str, body: dict) -> dict:
        """Cancel a subscription; repeating the cancellation is an idempotent no-op.

        Only ``{"status": "cancelled"}`` is supported because Premium cancellation is
        the sole update the current stories need. A repeated cancellation returns the
        stored record without a new version or webhook, so retries cannot multiply
        side effects in the consumer.
        """
        if body != {"status": "cancelled"}:
            raise MockError(400, 'the local mock only supports {"status": "cancelled"}')
        with self.lock:
            preapproval = self._find("preapproval", preapproval_id)
            if preapproval["status"] == "cancelled":
                return dict(preapproval)
            preapproval.update(
                status="cancelled",
                version=preapproval["version"] + 1,
                last_modified=now(),
                next_payment_date=None,
            )
            snapshot = dict(preapproval)
        self.notifier.send(self.notification_url, "subscription_preapproval", preapproval_id, "updated")
        return snapshot

    def replay(self, kind: str, resource_id: str) -> None:
        """Redeliver a notification for an existing record to test duplicate handling."""
        with self.lock:
            self._find(kind, resource_id)
            target = self.payment_targets.get(resource_id) if kind == "payment" else None
        if kind == "payment":
            self.notifier.send(target, "payment", resource_id, "payment.updated")
        else:
            self.notifier.send(self.notification_url, "subscription_preapproval", resource_id, "updated")


def checkout_page(preference: dict) -> str:
    """Render the payer's Checkout Pro stand-in with one button per test outcome."""
    rows = "".join(
        f"<li>{html.escape(item['title'])} × {item['quantity']} — "
        f"{html.escape(item['currency_id'])} {item['unit_price']}</li>"
        for item in preference["items"]
    )
    action = f"/mock/checkout/{html.escape(preference['id'])}"
    buttons = "".join(
        f'<button name="outcome" value="{outcome}">{label}</button> '
        for outcome, label in (
            ("approved", "Approve (APRO)"),
            ("pending", "Leave pending (CONT)"),
            ("rejected", "Reject (OTHE)"),
        )
    )
    return (
        "<h1>Mercado Pago local mock — checkout</h1>"
        f"<p>Reference: {html.escape(preference['external_reference'] or '-')}</p>"
        f"<ul>{rows}</ul><form method=\"post\" action=\"{action}\">{buttons}</form>"
    )


def subscription_page(preapproval: dict) -> str:
    """Render the subscription consent stand-in; only pending records can authorize."""
    recurring = preapproval["auto_recurring"]
    action = f"/mock/subscriptions/{html.escape(preapproval['id'])}/authorize"
    form = (
        f'<form method="post" action="{action}"><button>Authorize subscription</button></form>'
        if preapproval["status"] == "pending"
        else ""
    )
    return (
        "<h1>Mercado Pago local mock — subscription</h1>"
        f"<p>{html.escape(preapproval['reason'])}</p>"
        f"<p>{html.escape(recurring['currency_id'])} {recurring['transaction_amount']} every "
        f"{recurring['frequency']} {recurring['frequency_type']}</p>"
        f"<p>Status: {preapproval['status']}</p>{form}"
    )


def resource_route(path: str) -> tuple[str, str]:
    """Map provider read/update paths to a record kind and identifier."""
    for prefix, kind in RESOURCES.items():
        resource_id = path.removeprefix(prefix)
        if path.startswith(prefix) and resource_id and "/" not in resource_id:
            return kind, resource_id
    raise MockError(404, "resource not found")


class Handler(MockHandler):
    """Route Mercado Pago API calls, browser checkout pages and mock-only controls.

    Provider routes require a bearer token like the real API; the value is not checked
    because the mock owns no account. Browser pages and ``/mock/`` controls need none,
    since they stand in for the payer and for test tooling.
    """

    server_version = "DiscordiaMercadoPagoMock/1"

    def error_payload(self, error: MockError) -> dict:
        return {
            "message": error.message,
            "error": error.code or ERROR_NAMES.get(error.status, "error"),
            "status": error.status,
            "cause": [],
        }

    def route_get(self, url) -> None:
        mock = self.server.mock
        query = {name: values[0] for name, values in parse_qs(url.query).items()}
        if url.path == "/healthz":
            self.send_json(200, {"status": "ok"})
        elif url.path == "/checkout/v1/redirect":
            self.send_page(200, checkout_page(mock.get("preference", query.get("pref_id"))))
        elif url.path == "/subscriptions/checkout":
            preapproval = mock.get("preapproval", query.get("preapproval_id"))
            self.send_page(200, subscription_page(preapproval))
        else:
            self._authorize()
            self.send_json(200, mock.get(*resource_route(url.path)))

    def route_post(self, url) -> None:
        mock = self.server.mock
        if url.path.startswith("/mock/"):
            self._control(url.path)
        elif url.path == "/checkout/preferences":
            self._authorize()
            self.send_json(201, mock.create_preference(self.json_body()))
        elif url.path == "/preapproval":
            self._authorize()
            self.send_json(201, mock.create_preapproval(self.json_body()))
        else:
            raise MockError(404, "resource not found")

    def route_put(self, url) -> None:
        kind, resource_id = resource_route(url.path)
        if kind != "preapproval":
            raise MockError(404, "resource not found")
        self._authorize()
        self.send_json(200, self.server.mock.update_preapproval(resource_id, self.json_body()))

    def _control(self, path: str) -> None:
        """Serve checkout submissions and webhook replays that only exist locally."""
        mock = self.server.mock
        parts = path.removeprefix("/mock/").split("/")
        if len(parts) == 2 and parts[0] == "checkout":
            payment, redirect = mock.pay_preference(parts[1], self.form_value("outcome"))
            if redirect:
                self.send_redirect(redirect)
            else:
                self.send_page(200, f"<p>Payment {payment['id']}: {payment['status']}</p>")
        elif len(parts) == 3 and parts[0] == "subscriptions" and parts[2] == "authorize":
            self.send_redirect(mock.authorize_preapproval(parts[1]))
        elif len(parts) == 3 and parts[0] in ("payments", "preapproval") and parts[2] == "notifications":
            mock.replay("payment" if parts[0] == "payments" else "preapproval", parts[1])
            self.send_json(202, {"status": "queued"})
        else:
            raise MockError(404, "resource not found")

    def _authorize(self) -> None:
        scheme, _, token = self.headers.get("Authorization", "").partition(" ")
        if scheme != "Bearer" or not token.strip():
            raise MockError(401, "invalid access token")


def configure(environment: dict) -> MercadoPagoMock:
    """Build the mock from environment values, refusing unusable configuration.

    The webhook secret plays the role of Mercado Pago's per-application signature
    secret. Rejecting short or placeholder values keeps a copied ``.env.example``
    from producing signatures that every consumer would then accept.
    """
    secret = environment.get("MERCADOPAGO_MOCK_WEBHOOK_SECRET", "")
    if len(secret) < 32 or secret.startswith("replace-with-"):
        raise SystemExit("MERCADOPAGO_MOCK_WEBHOOK_SECRET must be a generated value of 32+ characters")
    try:
        public_url = http_url(
            environment.get("MERCADOPAGO_MOCK_PUBLIC_URL"), "MERCADOPAGO_MOCK_PUBLIC_URL", required=True
        )
        notification_url = http_url(
            environment.get("MERCADOPAGO_MOCK_NOTIFICATION_URL"), "MERCADOPAGO_MOCK_NOTIFICATION_URL"
        )
    except MockError as error:
        raise SystemExit(error.message) from error
    return MercadoPagoMock(public_url, Notifier(secret), notification_url)


if __name__ == "__main__":
    serve(Handler, configure(dict(os.environ)))
