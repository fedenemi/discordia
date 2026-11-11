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
        hook = "http://%s:%s/webhooks/mercado-pago?source=test" % self.receiver.server_address
        self.hook = hook
        self.http = self.serve(mercadopago.Handler)
        sender = common.WebhookSender(timeout_seconds=2, retry_seconds=0.01)
        notifier = mercadopago.Notifier(SECRET, sender)
        self.http.mock = mercadopago.MercadoPagoMock("http://127.0.0.1:18011", notifier, hook)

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
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            payload = response.read()
            content_type = response.getheader("Content-Type", "")
            parsed = json.loads(payload) if content_type == "application/json" else payload.decode()
            return response.status, dict(response.getheaders()), parsed
        finally:
            connection.close()

    def webhook(self):
        return self.receiver.received.get(timeout=3)

    def preference(self, **overrides):
        body = {
            "items": [{"id": "points-500", "title": "500 points", "quantity": 2, "unit_price": 750}],
            "external_reference": "order-42",
            "back_urls": {
                "success": "http://localhost:18008/billing/success?tab=points",
                "pending": "http://localhost:18008/billing/pending",
                "failure": "http://localhost:18008/billing/failure",
            },
        }
        status, _, preference = self.request(
            "POST", "/checkout/preferences", {**body, **overrides}, JSON
        )
        self.assertEqual(status, 201)
        return preference

    def pay(self, preference_id, outcome):
        form = {"Content-Type": "application/x-www-form-urlencoded"}
        return self.request("POST", f"/mock/checkout/{preference_id}", urlencode({"outcome": outcome}), form)

    def test_approved_checkout_redirects_notifies_and_reads_back(self):
        preference = self.preference()
        self.assertEqual(
            preference["init_point"],
            f"http://127.0.0.1:18011/checkout/v1/redirect?pref_id={preference['id']}",
        )
        status, _, page = self.request(
            "GET", preference["init_point"].removeprefix("http://127.0.0.1:18011")
        )
        self.assertEqual(status, 200)
        self.assertIn("500 points", page)

        status, headers, _ = self.pay(preference["id"], "approved")
        self.assertEqual(status, 303)
        location = urlsplit(headers["Location"])
        self.assertEqual(location.path, "/billing/success")
        query = parse_qs(location.query)
        self.assertEqual(query["tab"], ["points"])
        self.assertEqual(query["status"], ["approved"])
        self.assertEqual(query["external_reference"], ["order-42"])
        payment_id = query["payment_id"][0]

        path, webhook_headers, body, _ = self.webhook()
        self.assertTrue(path.startswith("/webhooks/mercado-pago?source=test&"))
        self.assertEqual(parse_qs(urlsplit(path).query)["type"], ["payment"])
        self.assertEqual(body["type"], "payment")
        self.assertEqual(body["action"], "payment.created")
        self.assertEqual(body["data"], {"id": payment_id})
        self.assertFalse(body["live_mode"])
        self.assertTrue(documented_signature_is_valid(path, webhook_headers))

        status, _, payment = self.request("GET", f"/v1/payments/{payment_id}", headers=TOKEN)
        self.assertEqual(status, 200)
        self.assertEqual(payment["id"], int(payment_id))
        self.assertEqual((payment["status"], payment["status_detail"]), ("approved", "accredited"))
        self.assertEqual(payment["transaction_amount"], 1500)
        self.assertEqual(payment["currency_id"], "ARS")
        self.assertEqual(payment["external_reference"], "order-42")
        self.assertIsNotNone(payment["date_approved"])

    def test_pending_and_rejected_outcomes_use_their_back_urls(self):
        preference = self.preference()
        for outcome, path, status in (
            ("pending", "/billing/pending", "in_process"),
            ("rejected", "/billing/failure", "rejected"),
        ):
            code, headers, _ = self.pay(preference["id"], outcome)
            self.assertEqual(code, 303)
            location = urlsplit(headers["Location"])
            self.assertEqual(location.path, path)
            self.assertEqual(parse_qs(location.query)["status"], [status])
            self.webhook()

    def test_preference_notification_url_overrides_application_url(self):
        override = self.hook.replace("/webhooks/mercado-pago?source=test", "/override")
        preference = self.preference(notification_url=override, back_urls={})
        status, _, page = self.pay(preference["id"], "approved")
        self.assertEqual(status, 200)
        self.assertIn("approved", page)
        path, _, _, _ = self.webhook()
        self.assertTrue(path.startswith("/override?"))

    def test_webhook_retries_with_fresh_signatures_and_can_be_replayed(self):
        self.receiver.failures = 1
        payment_id = parse_qs(
            urlsplit(self.pay(self.preference()["id"], "approved")[1]["Location"]).query
        )["payment_id"][0]
        first = self.webhook()
        second = self.webhook()
        self.assertTrue(first[3])
        self.assertFalse(second[3])
        self.assertNotEqual(first[1]["x-request-id"], second[1]["x-request-id"])
        self.assertTrue(documented_signature_is_valid(second[0], second[1]))

        status, _, _ = self.request("POST", f"/mock/payments/{payment_id}/notifications")
        self.assertEqual(status, 202)
        path, headers, body, _ = self.webhook()
        self.assertEqual(body["action"], "payment.updated")
        self.assertEqual(body["data"], {"id": payment_id})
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
        self.assertEqual(status, 201)
        self.assertEqual(preapproval["status"], "pending")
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

    def test_api_requires_bearer_token_and_valid_bodies(self):
        status, _, error = self.request("POST", "/checkout/preferences", {"items": []})
        self.assertEqual((status, error["error"]), (401, "unauthorized"))
        status, _, error = self.request("POST", "/checkout/preferences", {"items": []}, JSON)
        self.assertEqual((status, error["status"]), (400, 400))
        bad_redirect = {"success": "http://localhost:18008/ok\r\nSet-Cookie: x=1"}
        status, _, _ = self.request(
            "POST",
            "/checkout/preferences",
            {"items": [{"title": "x", "quantity": 1, "unit_price": 1}], "back_urls": bad_redirect},
            JSON,
        )
        self.assertEqual(status, 400)
        status, _, _ = self.request("GET", "/v1/payments/999", headers=TOKEN)
        self.assertEqual(status, 404)
        status, _, _ = self.request("GET", "/checkout/v1/redirect?pref_id=missing")
        self.assertEqual(status, 404)

    def test_checkout_page_escapes_caller_text(self):
        preference = self.preference(
            items=[{"title": "<script>alert(1)</script>", "quantity": 1, "unit_price": 10}]
        )
        _, headers, page = self.request("GET", f"/checkout/v1/redirect?pref_id={preference['id']}")
        self.assertNotIn("<script>", page)
        self.assertIn("&lt;script&gt;", page)
        self.assertIn("default-src 'none'", headers["Content-Security-Policy"])

    def test_configuration_rejects_placeholder_or_short_secrets(self):
        base = {"MERCADOPAGO_MOCK_PUBLIC_URL": "http://127.0.0.1:18011"}
        for secret in ("", "short", "replace-with-a-local-payments-webhook-secret"):
            with self.assertRaises(SystemExit):
                mercadopago.configure({**base, "MERCADOPAGO_MOCK_WEBHOOK_SECRET": secret})
        with self.assertRaises(SystemExit):
            mercadopago.configure({"MERCADOPAGO_MOCK_WEBHOOK_SECRET": SECRET})
        mock = mercadopago.configure({**base, "MERCADOPAGO_MOCK_WEBHOOK_SECRET": SECRET})
        self.assertIsNone(mock.notification_url)


if __name__ == "__main__":
    unittest.main()
