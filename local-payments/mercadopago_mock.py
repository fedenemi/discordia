"""Imitate the Mercado Pago endpoints Discordia needs for ARS payments, for Compose only.

Discordia bills Argentine users through Mercado Pago (see ADR 0015). Testing against
the real sandbox needs internet access, a developer account and a public HTTPS
webhook URL, so this process stands in for the provider during local development:

* Checkout Pro via the Orders API: ``POST /v1/orders`` (with ``X-Idempotency-Key``)
  returns a ``checkout_url`` that opens a local checkout page where a developer
  approves, leaves pending or rejects the payment. ``GET /v1/orders/{id}`` returns
  the result. Mercado Pago marks the older Preferences API as soon to be
  discontinued, so it is not imitated.
* Subscriptions without a plan: ``POST /preapproval`` returns an ``init_point`` where
  the payer authorizes it. ``GET`` and ``PUT /preapproval/{id}`` read and cancel it.
* Webhooks: each state change is POSTed to the notification URL with the documented
  ``x-signature`` HMAC-SHA256 header, so a consumer exercises its real verification
  code. Delivery is retried briefly and can be replayed to test duplicate handling.

State lives in memory on purpose: a restart forgets every record, which suits a
disposable development double and avoids pretending to be a durable ledger. The mock
never contacts Mercado Pago and accepts any bearer token; real credentials must never
be configured here. It does not simulate order cancellation, refunds, chargebacks,
renewal charges, card tokenization, plans or provider outages. Field names follow the
public documentation; IDs are synthetic.
"""

import hashlib
import hmac
import html
import json
import os
import re
import secrets
import threading
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal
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
ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
MONEY_VALUE = re.compile(r"\A\d{1,10}(\.\d{1,2})?\Z")
# Outcomes mirror the documented test cardholder names APRO, CONT and OTHE:
# order status, status detail, redirect status and the matching config.online URL.
ORDER_OUTCOMES = {
    "approved": ("processed", "accredited", "approved", "success_url"),
    "pending": ("processing", "in_process", "pending", "pending_url"),
    "rejected": ("failed", "processing_error", "rejected", "failure_url"),
}
# Properties the Orders API accepts on creation; anything else is refused like the API.
ORDER_PROPERTIES = {
    "type", "external_reference", "transactions", "payer", "total_amount", "capture_mode",
    "processing_mode", "description", "marketplace", "marketplace_fee", "items", "config",
    "checkout_available_at", "expiration_time", "currency", "additional_info", "shipment",
    "integration_data",
}
# Billing periods are approximate: a month is 30 days in this mock.
FREQUENCY_DAYS = {"days": 1, "months": 30}
RESOURCES = {"/v1/orders/": "order", "/preapproval/": "preapproval"}
ERROR_NAMES = {400: "bad_request", 401: "unauthorized", 404: "not_found", 413: "payload_too_large"}


def now() -> str:
    """Return provider-style ISO timestamps in Argentina time with milliseconds."""
    return datetime.now(ARGENTINA).isoformat(timespec="milliseconds")


def utc_now() -> str:
    """Return the UTC timestamps the Orders API uses."""
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def ulid_id(prefix: str) -> str:
    """Generate a test-environment ID shaped like the Orders API's ULID identifiers."""
    return prefix + "".join(secrets.choice(ULID_ALPHABET) for _ in range(24))


def amount(value: object, field: str) -> Decimal:
    """Parse an Orders API decimal string, which must be positive."""
    if not isinstance(value, str) or not MONEY_VALUE.fullmatch(value):
        raise MockError(400, f"expected decimal string for {field}", code="property_type")
    parsed = Decimal(value)
    if parsed <= 0:
        raise MockError(400, f"{field} cannot be zero", code="invalid_total_amount")
    return parsed


def sign(secret: str, data_id: str, request_id: str, timestamp: str) -> str:
    """Compute the documented ``x-signature`` ``v1`` value for one notification.

    Mercado Pago signs ``id:<data.id>;request-id:<x-request-id>;ts:<ts>;`` with
    HMAC-SHA256 and the application's webhook secret, lowercasing alphanumeric
    ``data.id`` values such as order IDs. A matching signature proves only that the
    sender knows the secret; it does not prove the body is current, so consumers must
    still fetch the resource by ID before granting anything.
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

    def send(self, url: str | None, topic: str, data: dict, action: str) -> None:
        """Queue one notification when an application or resource URL is configured."""
        if url is None:
            return
        resource_id = data["id"]
        body = json.dumps(
            {
                "id": secrets.randbelow(10**12),
                "live_mode": False,
                "type": topic,
                "date_created": utc_now(),
                "user_id": str(COLLECTOR_ID),
                "application_id": str(APPLICATION_ID),
                "api_version": "v1",
                "action": action,
                "data": data,
            }
        ).encode()
        target = with_query(url, {"data.id": resource_id, "type": topic})
        self.sender.send(target, body, lambda: self._headers(resource_id), f"{topic} {resource_id}")

    def _headers(self, resource_id: str) -> dict:
        timestamp = str(int(time.time() * 1000))
        request_id = str(uuid4())
        signature = sign(self.secret, resource_id, request_id, timestamp)
        return {"x-request-id": request_id, "x-signature": f"ts={timestamp},v1={signature}"}


def order_summary(order: dict) -> dict:
    """Return the order fields Mercado Pago includes in an order webhook's ``data``."""
    keys = ("id", "type", "status", "status_detail", "external_reference", "total_amount",
            "total_paid_amount", "transactions", "items")
    summary = {key: order[key] for key in keys if key in order}
    summary.update(currency_id=order["currency"], version=order["version"])
    return json.loads(json.dumps(summary))


class MercadoPagoMock:
    """Own the in-memory provider records and every state transition.

    One lock serializes transitions and the idempotency table, so a retried order
    creation cannot create two orders and a buyer cannot pay one order twice. Readers
    receive deep copies taken under the lock. Webhooks are queued after the transition
    is stored, so a consumer that reacts immediately reads the new state.
    """

    def __init__(self, public_url: str, notifier: Notifier, notification_url: str | None) -> None:
        self.public_url = public_url.rstrip("/")
        self.notifier = notifier
        self.notification_url = notification_url
        self.lock = threading.Lock()
        self.records: dict[str, dict[str, dict]] = {kind: {} for kind in RESOURCES.values()}
        # Idempotency keys map to the request body fingerprint and the order created.
        self.idempotency: dict[str, tuple[str, str]] = {}
        self.next_reference = 1_000_000_001

    def get(self, kind: str, resource_id: str | None) -> dict:
        """Return a deep copy of one stored record or a provider-style 404."""
        with self.lock:
            return json.loads(json.dumps(self._find(kind, resource_id)))

    def _find(self, kind: str, resource_id: str | None) -> dict:
        record = self.records[kind].get(resource_id or "")
        if record is None:
            raise MockError(404, f"{kind} not found", code=f"{kind}_not_found")
        return record

    def create_order(self, body: dict, idempotency_key: str | None) -> tuple[int, dict]:
        """Create a Checkout Pro order once per ``X-Idempotency-Key``.

        Mercado Pago tells integrators to send a unique key per attempt. Repeating a key
        with the identical body returns the original order with ``200``, so a timed-out
        create is safe to retry; reusing a key for a different body is a ``409``.
        """
        if not idempotency_key:
            raise MockError(400, "Missing HTTP header: X-Idempotency-Key", code="empty_required_header")
        if len(idempotency_key) > 128:
            raise MockError(400, "X-Idempotency-Key length exceeds 128 characters",
                            code="invalid_idempotency_key_length")
        fingerprint = hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest()
        with self.lock:
            previous = self.idempotency.get(idempotency_key)
            if previous and previous[0] == fingerprint:
                return 200, json.loads(json.dumps(self.records["order"][previous[1]]))
            if previous:
                raise MockError(409, "X-Idempotency-Key already used", code="idempotency_key_already_used")
            order = self._new_order(body)
            self.records["order"][order["id"]] = order
            self.idempotency[idempotency_key] = (fingerprint, order["id"])
            return 201, json.loads(json.dumps(order))

    def _new_order(self, body: dict) -> dict:
        unsupported = sorted(set(body) - ORDER_PROPERTIES)
        if unsupported:
            raise MockError(400, f"unsupported properties: {', '.join(unsupported)}", code="unsupported_properties")
        if body.get("type") != "online":
            raise MockError(400, f"invalid value '{body.get('type')}', expected one of: online", code="property_value")
        if body.get("processing_mode") != "manual":
            raise MockError(400, "processing_mode must be manual for Checkout Pro", code="property_value")
        if body.get("capture_mode", "automatic_async") not in ("automatic", "automatic_async"):
            raise MockError(400, "capture_mode must be automatic or automatic_async", code="property_value")
        total = amount(body.get("total_amount"), "total_amount")
        items = self._items(body.get("items"), total)
        payer = body.get("payer")
        if payer is not None and (not isinstance(payer, dict) or not payer.get("email")):
            raise MockError(400, "required property 'email' is missing", code="required_properties")
        order_id = ulid_id("ORDTST01")
        created = utc_now()
        order = {
            "id": order_id,
            "type": "online",
            "processing_mode": "manual",
            "status": "created",
            "status_detail": "created",
            "capture_mode": body.get("capture_mode", "automatic_async"),
            "external_reference": text(body.get("external_reference"), "external_reference"),
            "description": text(body.get("description"), "description") or (items[0]["title"] if items else ""),
            "total_amount": body["total_amount"],
            "total_paid_amount": "0.00",
            "checkout_url": f"{self.public_url}/checkout/v1/redirect?order_id={order_id}",
            "expiration_time": text(body.get("expiration_time"), "expiration_time") or "P1D",
            "country_code": "ARG",
            "user_id": str(COLLECTOR_ID),
            "currency": "ARS",
            "created_date": created,
            "last_updated_date": created,
            "integration_data": {"application_id": str(APPLICATION_ID)},
            "config": {"online": self._online_config(body.get("config")), "payment_method": {}},
            "items": items,
            "version": 1,
        }
        if payer is not None:
            order["payer"] = {"email": text(payer["email"], "payer.email")}
        return order

    @staticmethod
    def _items(value: object, total: Decimal) -> list[dict]:
        if value is None:
            return []
        if not isinstance(value, list) or not value:
            raise MockError(400, "items must be a non-empty array", code="minimum_properties")
        items, item_sum = [], Decimal(0)
        for index, item in enumerate(value):
            if not isinstance(item, dict):
                raise MockError(400, f"items[{index}] must be an object", code="property_type")
            quantity = positive_integer(item.get("quantity"), f"items[{index}].quantity")
            item_sum += amount(item.get("unit_price"), f"items[{index}].unit_price") * quantity
            items.append({
                "title": text(item.get("title"), f"items[{index}].title", required=True),
                "unit_price": item["unit_price"],
                "quantity": quantity,
                "external_code": text(item.get("external_code"), "external_code"),
            })
        if item_sum != total:
            raise MockError(400, "Order items total amount sum does not match order total amount",
                            code="order_items_total_amount_mismatch")
        return items

    @staticmethod
    def _online_config(config: object) -> dict:
        online = (config or {}).get("online") if isinstance(config, dict) else None
        if online is None:
            return {"retries": {"allowed": False}}
        if not isinstance(online, dict):
            raise MockError(400, "config.online must be an object", code="property_type")
        if online.get("auto_return") not in (None, "approved", "all"):
            raise MockError(400, "config.online.auto_return must be approved or all", code="property_value")
        if online.get("auto_return") and not online.get("success_url"):
            raise MockError(400, "auto_return requires config.online.success_url", code="required_properties")
        result = {"retries": {"allowed": False}}
        for key in ("success_url", "pending_url", "failure_url", "callback_url"):
            url = http_url(online.get(key), f"config.online.{key}")
            if url:
                result[key] = url
        if online.get("auto_return"):
            result["auto_return"] = online["auto_return"]
        return result

    def pay_order(self, order_id: str, outcome: str) -> tuple[dict, str | None]:
        """Record the buyer's single checkout attempt; return the order and back URL.

        Orders allow no retries here (``config.online.retries.allowed`` is false), so a
        processed, processing or failed order cannot be paid again. Owners still grant
        an order at most once, keyed by its ID, whatever the number of webhooks.
        """
        if outcome not in ORDER_OUTCOMES:
            raise MockError(400, "outcome must be approved, pending or rejected")
        status, _, redirect_status, url_key = ORDER_OUTCOMES[outcome]
        with self.lock:
            order = self._find("order", order_id)
            if order["status"] != "created":
                raise MockError(400, "the order is no longer waiting for the buyer")
            reference = self._settle(order, outcome)
            summary = order_summary(order)
            online = order["config"]["online"]
        target = online.get("callback_url") or self.notification_url
        self.notifier.send(target, "order", summary, f"order.{status}")
        back_url = online.get(url_key)
        if not back_url:
            return summary, None
        redirect = {
            "collection_id": reference,
            "collection_status": redirect_status,
            "payment_id": reference,
            "status": redirect_status,
            "external_reference": order["external_reference"],
            "payment_type": "credit_card",
            "order_id": order_id,
            "site_id": "MLA",
        }
        return summary, with_query(back_url, redirect)

    def _settle(self, order: dict, outcome: str) -> str:
        """Attach the single payment attempt to a locked order; return its reference."""
        status, detail, _, _ = ORDER_OUTCOMES[outcome]
        reference = str(self.next_reference)
        self.next_reference += 1
        payment = {
            "id": ulid_id("PAY01"),
            "reference": {"id": reference},
            "status": status,
            "status_detail": detail,
            "amount": order["total_amount"],
            "paid_amount": order["total_amount"] if status == "processed" else "0.00",
            "attempt_number": 1,
            "payment_method": {"id": "master", "type": "credit_card", "installments": 1},
        }
        order.update(
            status=status,
            status_detail=detail,
            total_paid_amount=payment["paid_amount"],
            transactions={"payments": [payment]},
            last_updated_date=utc_now(),
            version=order["version"] + 1,
        )
        return reference

    def create_preapproval(self, body: dict) -> dict:
        """Store a pending subscription without plan whose init_point asks for consent.

        Card-token creation (``status: authorized`` with ``card_token_id``) belongs to
        card capture and is not simulated, so only pending creation is accepted and the
        payer authorizes on the local checkout page.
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
        self.notifier.send(self.notification_url, "subscription_preapproval", {"id": preapproval_id}, "updated")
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
        self.notifier.send(self.notification_url, "subscription_preapproval", {"id": preapproval_id}, "updated")
        return snapshot

    def replay(self, kind: str, resource_id: str) -> None:
        """Redeliver a notification for an existing record to test duplicate handling."""
        with self.lock:
            record = self._find(kind, resource_id)
            if kind == "order":
                target = record["config"]["online"].get("callback_url") or self.notification_url
                summary = order_summary(record)
        if kind == "order":
            self.notifier.send(target, "order", summary, f"order.{summary['status']}")
        else:
            self.notifier.send(self.notification_url, "subscription_preapproval", {"id": resource_id}, "updated")


def checkout_page(order: dict) -> str:
    """Render the buyer's Checkout Pro stand-in with one button per test outcome."""
    rows = "".join(
        f"<li>{html.escape(item['title'])} × {item['quantity']} — ARS {html.escape(item['unit_price'])}</li>"
        for item in order["items"]
    ) or f"<li>{html.escape(order['description'] or '-')}</li>"
    action = f"/mock/checkout/{html.escape(order['id'])}"
    buttons = "".join(
        f'<button name="outcome" value="{outcome}">{label}</button> '
        for outcome, label in (
            ("approved", "Approve (APRO)"),
            ("pending", "Leave pending (CONT)"),
            ("rejected", "Reject (OTHE)"),
        )
    )
    form = f'<form method="post" action="{action}">{buttons}</form>' if order["status"] == "created" else ""
    return (
        "<h1>Mercado Pago local mock — checkout</h1>"
        f"<p>Reference: {html.escape(order['external_reference'] or '-')}</p>"
        f"<ul>{rows}</ul><p>Total: ARS {html.escape(order['total_amount'])}</p>"
        f"<p>Status: {order['status']}</p>{form}"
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
    since they stand in for the payer and for test tooling. Orders API routes answer
    errors as ``{"errors": [...]}``; the older subscription routes keep the v1 shape.
    """

    server_version = "DiscordiaMercadoPagoMock/2"

    def error_payload(self, error: MockError) -> dict:
        if self.path.startswith("/v1/orders"):
            code = error.code or ERROR_NAMES.get(error.status, "error")
            return {"errors": [{"code": code, "message": error.message, "details": []}]}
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
            self.send_page(200, checkout_page(mock.get("order", query.get("order_id"))))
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
        elif url.path == "/v1/orders":
            self._authorize()
            key = self.headers.get("X-Idempotency-Key")
            self.send_json(*mock.create_order(self.json_body(), key))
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
            order, redirect = mock.pay_order(parts[1], self.form_value("outcome"))
            if redirect:
                self.send_redirect(redirect)
            else:
                self.send_page(200, f"<p>Order {html.escape(order['id'])}: {order['status']}</p>")
        elif len(parts) == 3 and parts[0] == "subscriptions" and parts[2] == "authorize":
            self.send_redirect(mock.authorize_preapproval(parts[1]))
        elif len(parts) == 3 and parts[0] in ("orders", "preapproval") and parts[2] == "notifications":
            mock.replay("order" if parts[0] == "orders" else "preapproval", parts[1])
            self.send_json(202, {"status": "queued"})
        else:
            raise MockError(404, "resource not found")

    def _authorize(self) -> None:
        scheme, _, token = self.headers.get("Authorization", "").partition(" ")
        if scheme != "Bearer" or not token.strip():
            raise MockError(401, "invalid access token", code="unauthorized")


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
