"""Exercise the local Mercado Pago mock over real HTTP, including signed webhooks."""

import hashlib
import hmac
import http.client
import importlib
import json
import queue
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "local-payments"))
mercadopago = importlib.import_module("mercadopago_mock")
common = importlib.import_module("mock_common")

PUBLIC = "http://127.0.0.1:18011"
SECRET = "s" * 40
TOKEN = {"Authorization": "Bearer TEST-local-mock"}
JSON = {**TOKEN, "Content-Type": "application/json"}


class Receiver(BaseHTTPRequestHandler):
    """Record webhooks; fail the first ``failures`` deliveries to exercise retries."""

    def log_message(self, _format, *_args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        failing = self.server.failures > 0
        self.server.failures -= 1
        headers = {name.lower(): value for name, value in self.headers.items()}
        self.server.received.put((self.path, headers, json.loads(body), failing))
        self.send_response(500 if failing else 200)
        self.send_header("Content-Length", "0")
        self.end_headers()


def documented_signature_is_valid(path, headers):
    """Verify independently with the manifest from Mercado Pago's webhook guide."""
    parts = dict(part.split("=", 1) for part in headers["x-signature"].split(","))
    data_id = parse_qs(urlsplit(path).query)["data.id"][0].lower()
    manifest = f"id:{data_id};request-id:{headers['x-request-id']};ts:{parts['ts']};"
    expected = hmac.new(SECRET.encode(), manifest.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, parts["v1"])


class MercadoPagoMockTests(unittest.TestCase):
    def setUp(self):
        self.receiver = self.serve(Receiver)
        self.receiver.received = queue.Queue()
        self.receiver.failures = 0
        self.hook = "http://%s:%s/webhooks/mercado-pago?source=test" % self.receiver.server_address
        self.http = self.serve(mercadopago.Handler)
        sender = common.WebhookSender(timeout_seconds=2, retry_seconds=0.01)
        notifier = mercadopago.Notifier(SECRET, sender)
        self.http.mock = mercadopago.MercadoPagoMock(PUBLIC, notifier, self.hook)

    def serve(self, handler):
        http_server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=http_server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 2)
        self.addCleanup(http_server.server_close)
        self.addCleanup(http_server.shutdown)
        return http_server

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection(*self.http.server_address, timeout=3)
        try:
            if isinstance(body, dict):
                body = json.dumps(body)
            connection.request(method, path.removeprefix(PUBLIC), body, headers or {})
            response = connection.getresponse()
            payload = response.read()
            content_type = response.getheader("Content-Type", "")
            parsed = json.loads(payload) if content_type == "application/json" else payload.decode()
            return response.status, dict(response.getheaders()), parsed
        finally:
            connection.close()

    def webhook(self):
        return self.receiver.received.get(timeout=3)

    def order_body(self, **overrides):
        body = {
            "type": "online",
            "processing_mode": "manual",
            "total_amount": "1500.00",
            "external_reference": "order-42",
            "payer": {"email": "buyer@example.com"},
            "items": [{"title": "500 points", "quantity": 2, "unit_price": "750.00"}],
            "config": {"online": {
                "success_url": "http://localhost:18008/billing/success?tab=points",
                "pending_url": "http://localhost:18008/billing/pending",
                "failure_url": "http://localhost:18008/billing/failure",
                "auto_return": "approved",
            }},
        }
        return {**body, **overrides}

    def order(self, key="order-42-attempt-1", **overrides):
        headers = {**JSON, "X-Idempotency-Key": key}
        return self.request("POST", "/v1/orders", self.order_body(**overrides), headers)

    def pay(self, order_id, outcome):
        form = {"Content-Type": "application/x-www-form-urlencoded"}
        return self.request("POST", f"/mock/checkout/{order_id}", urlencode({"outcome": outcome}), form)

    def test_approved_checkout_redirects_notifies_and_reads_back(self):
        status, _, order = self.order()
        self.assertEqual((status, order["status"], order["status_detail"]), (201, "created", "created"))
        self.assertRegex(order["id"], r"\AORDTST01[0-9A-Z]{24}\Z")
        self.assertEqual(order["checkout_url"], f"{PUBLIC}/checkout/v1/redirect?order_id={order['id']}")
        self.assertEqual((order["total_paid_amount"], order["currency"]), ("0.00", "ARS"))
        status, _, page = self.request("GET", order["checkout_url"])
        self.assertEqual(status, 200)
        self.assertIn("500 points", page)

        status, headers, _ = self.pay(order["id"], "approved")
        location = urlsplit(headers["Location"])
        self.assertEqual((status, location.path), (303, "/billing/success"))
        query = parse_qs(location.query)
        self.assertEqual((query["tab"], query["status"], query["order_id"]), (["points"], ["approved"], [order["id"]]))
        self.assertEqual(query["external_reference"], ["order-42"])

        path, webhook_headers, body, _ = self.webhook()
        self.assertTrue(path.startswith("/webhooks/mercado-pago?source=test&"))
        self.assertEqual(parse_qs(urlsplit(path).query)["type"], ["order"])
        self.assertEqual((body["type"], body["action"], body["data"]["id"]), ("order", "order.processed", order["id"]))
        self.assertEqual(body["data"]["status_detail"], "accredited")
        self.assertFalse(body["live_mode"])
        self.assertTrue(documented_signature_is_valid(path, webhook_headers))

        status, _, paid = self.request("GET", f"/v1/orders/{order['id']}", headers=TOKEN)
        payment = paid["transactions"]["payments"][0]
        self.assertEqual((status, paid["status"], paid["status_detail"]), (200, "processed", "accredited"))
        self.assertEqual((paid["total_paid_amount"], payment["status"]), ("1500.00", "processed"))
        self.assertEqual(payment["reference"]["id"], query["payment_id"][0])

    def test_pending_and_rejected_outcomes_use_their_urls_and_cannot_pay_twice(self):
        for key, outcome, path, redirect_status, order_status in (
            ("k-pending", "pending", "/billing/pending", "pending", "processing"),
            ("k-rejected", "rejected", "/billing/failure", "rejected", "failed"),
        ):
            _, _, order = self.order(key=key)
            status, headers, _ = self.pay(order["id"], outcome)
            location = urlsplit(headers["Location"])
            self.assertEqual((status, location.path), (303, path))
            self.assertEqual(parse_qs(location.query)["status"], [redirect_status])
            self.assertEqual(self.webhook()[2]["data"]["status"], order_status)
            status, _, _ = self.pay(order["id"], "approved")
            self.assertEqual(status, 400)

    def test_idempotency_key_is_required_and_scoped_to_one_body(self):
        status, _, error = self.request("POST", "/v1/orders", self.order_body(), JSON)
        self.assertEqual((status, error["errors"][0]["code"]), (400, "empty_required_header"))
        _, _, first = self.order(key="same-key")
        status, _, repeated = self.order(key="same-key")
        self.assertEqual((status, repeated["id"]), (200, first["id"]))
        status, _, error = self.order(key="same-key", external_reference="other")
        self.assertEqual((status, error["errors"][0]["code"]), (409, "idempotency_key_already_used"))

    def test_order_validation_matches_documented_errors(self):
        cases = (
            ({"total_amount": "1000.00"}, "order_items_total_amount_mismatch"),
            ({"type": "point"}, "property_value"),
            ({"processing_mode": "automatic"}, "property_value"),
            ({"payer": {"first_name": "x"}}, "required_properties"),
            ({"unknown_field": True}, "unsupported_properties"),
            ({"total_amount": 1500}, "property_type"),
        )
        for index, (override, code) in enumerate(cases):
            status, _, error = self.order(key=f"invalid-{index}", **override)
            self.assertEqual((status, error["errors"][0]["code"]), (400, code), override)
        status, _, error = self.request("POST", "/v1/orders", self.order_body(), {"X-Idempotency-Key": "x"})
        self.assertEqual((status, error["errors"][0]["code"]), (401, "unauthorized"))
        status, _, error = self.request("GET", "/v1/orders/ORDTST01MISSING", headers=TOKEN)
        self.assertEqual((status, error["errors"][0]["code"]), (404, "order_not_found"))

    def test_callback_url_overrides_application_url_and_no_back_url_shows_result(self):
        callback = self.hook.replace("/webhooks/mercado-pago?source=test", "/override")
        _, _, order = self.order(config={"online": {"callback_url": callback}})
        status, _, page = self.pay(order["id"], "approved")
        self.assertEqual(status, 200)
        self.assertIn("processed", page)
        self.assertTrue(self.webhook()[0].startswith("/override?"))

    def test_webhook_retries_with_fresh_signatures_and_can_be_replayed(self):
        self.receiver.failures = 1
        _, _, order = self.order()
        self.pay(order["id"], "approved")
        first, second = self.webhook(), self.webhook()
        self.assertTrue(first[3])
        self.assertFalse(second[3])
        self.assertNotEqual(first[1]["x-request-id"], second[1]["x-request-id"])
        self.assertTrue(documented_signature_is_valid(second[0], second[1]))

        status, _, _ = self.request("POST", f"/mock/orders/{order['id']}/notifications")
        self.assertEqual(status, 202)
        path, headers, body, _ = self.webhook()
        self.assertEqual((body["action"], body["data"]["id"]), ("order.processed", order["id"]))
        self.assertTrue(documented_signature_is_valid(path, headers))

    def test_subscription_authorize_and_idempotent_cancel(self):
        body = {
            "reason": "Discordia Premium",
            "external_reference": "premium-user-7",
            "payer_email": "test_user_123@testuser.com",
            "back_url": "http://localhost:18008/premium/return",
            "auto_recurring": {
                "frequency": 1,
                "frequency_type": "months",
                "transaction_amount": 2500,
                "currency_id": "ARS",
            },
        }
        status, _, preapproval = self.request("POST", "/preapproval", body, JSON)
        self.assertEqual((status, preapproval["status"]), (201, "pending"))
        self.assertRegex(preapproval["id"], r"\A[0-9a-f]{32}\Z")
        self.assertTrue(preapproval["init_point"].endswith(f"preapproval_id={preapproval['id']}"))

        status, headers, _ = self.request("POST", f"/mock/subscriptions/{preapproval['id']}/authorize")
        self.assertEqual(status, 303)
        self.assertEqual(
            headers["Location"],
            f"http://localhost:18008/premium/return?preapproval_id={preapproval['id']}",
        )
        path, webhook_headers, notification, _ = self.webhook()
        self.assertEqual(notification["type"], "subscription_preapproval")
        self.assertEqual(notification["data"], {"id": preapproval["id"]})
        self.assertTrue(documented_signature_is_valid(path, webhook_headers))

        status, _, authorized = self.request("GET", f"/preapproval/{preapproval['id']}", headers=TOKEN)
        self.assertEqual((status, authorized["status"], authorized["version"]), (200, "authorized", 1))
        self.assertIsNotNone(authorized["next_payment_date"])

        cancel = {"status": "cancelled"}
        status, _, cancelled = self.request("PUT", f"/preapproval/{preapproval['id']}", cancel, JSON)
        self.assertEqual((status, cancelled["status"], cancelled["version"]), (200, "cancelled", 2))
        self.webhook()
        status, _, repeated = self.request("PUT", f"/preapproval/{preapproval['id']}", cancel, JSON)
        self.assertEqual((status, repeated["version"]), (200, 2))
        self.assertTrue(self.receiver.received.empty())

        status, _, error = self.request("PUT", f"/preapproval/{preapproval['id']}", {"status": "paused"}, JSON)
        self.assertEqual((status, error["error"]), (400, "bad_request"))
        status, _, _ = self.request("POST", f"/mock/subscriptions/{preapproval['id']}/authorize")
        self.assertEqual(status, 400)

    def test_checkout_page_escapes_caller_text(self):
        _, _, order = self.order(items=[{"title": "<script>alert(1)</script>", "quantity": 1, "unit_price": "1500.00"}])
        _, headers, page = self.request("GET", order["checkout_url"])
        self.assertNotIn("<script>", page)
        self.assertIn("&lt;script&gt;", page)
        self.assertIn("default-src 'none'", headers["Content-Security-Policy"])

    def test_configuration_rejects_placeholder_or_short_secrets(self):
        base = {"MERCADOPAGO_MOCK_PUBLIC_URL": PUBLIC}
        for secret in ("", "short", "replace-with-a-local-mercadopago-webhook-secret"):
            with self.assertRaises(SystemExit):
                mercadopago.configure({**base, "MERCADOPAGO_MOCK_WEBHOOK_SECRET": secret})
        with self.assertRaises(SystemExit):
            mercadopago.configure({"MERCADOPAGO_MOCK_WEBHOOK_SECRET": SECRET})
        mock = mercadopago.configure({**base, "MERCADOPAGO_MOCK_WEBHOOK_SECRET": SECRET})
        self.assertIsNone(mock.notification_url)


if __name__ == "__main__":
    unittest.main()
