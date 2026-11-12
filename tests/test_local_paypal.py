"""Exercise the local PayPal mock over real HTTP, including signed webhooks."""

import base64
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
paypal = importlib.import_module("paypal_mock")
common = importlib.import_module("mock_common")

PUBLIC = "http://127.0.0.1:18012"
CLIENT_ID = "discordia-local-paypal-client"
SECRET = "p" * 40
WEBHOOK_ID = "WH-LOCAL-TEST"


class Receiver(BaseHTTPRequestHandler):
    """Record webhook deliveries and acknowledge them."""

    def log_message(self, _format, *_args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        headers = {name.lower(): value for name, value in self.headers.items()}
        self.server.received.put((headers, json.loads(body)))
        self.send_response(200)
        self.send_header("Content-Length", "0")
        self.end_headers()


class PayPalMockTests(unittest.TestCase):
    def setUp(self):
        self.receiver = self.serve(Receiver)
        self.receiver.received = queue.Queue()
        hook = "http://%s:%s/webhooks/paypal" % self.receiver.server_address
        sender = common.WebhookSender(timeout_seconds=2, retry_seconds=0.01)
        webhooks = paypal.Webhooks(PUBLIC, WEBHOOK_ID, hook, sender)
        self.http = self.serve(paypal.Handler)
        self.http.mock = paypal.PayPalMock(PUBLIC, CLIENT_ID, SECRET, webhooks)
        self.auth = {"Authorization": f"Bearer {self.token()}", "Content-Type": "application/json"}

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

    def token(self, secret=SECRET, grant_type="client_credentials"):
        basic = base64.b64encode(f"{CLIENT_ID}:{secret}".encode()).decode()
        headers = {"Authorization": f"Basic {basic}", "Content-Type": "application/x-www-form-urlencoded"}
        status, _, body = self.request("POST", "/v1/oauth2/token", urlencode({"grant_type": grant_type}), headers)
        return body["access_token"] if status == 200 else (status, body)

    def webhook(self, event_type):
        headers, event = self.receiver.received.get(timeout=3)
        self.assertEqual(event["event_type"], event_type)
        return headers, event

    def verify(self, headers, event, webhook_id=WEBHOOK_ID):
        body = {
            "auth_algo": headers["paypal-auth-algo"],
            "cert_url": headers["paypal-cert-url"],
            "transmission_id": headers["paypal-transmission-id"],
            "transmission_sig": headers["paypal-transmission-sig"],
            "transmission_time": headers["paypal-transmission-time"],
            "webhook_id": webhook_id,
            "webhook_event": event,
        }
        status, _, result = self.request("POST", "/v1/notifications/verify-webhook-signature", body, self.auth)
        self.assertEqual(status, 200)
        return result["verification_status"]

    def order(self, wallet=True, request_id=None, value="9.99"):
        context = {"return_url": "http://localhost:18008/billing/paypal/return?tab=points",
                   "cancel_url": "http://localhost:18008/billing/paypal/cancel"}
        body = {"intent": "CAPTURE", "purchase_units": [
            {"reference_id": "points-500", "custom_id": "order-42", "description": "500 points",
             "amount": {"currency_code": "USD", "value": value}}]}
        if wallet:
            body["payment_source"] = {"paypal": {"experience_context": context}}
        else:
            body["application_context"] = context
        headers = {**self.auth, **({"PayPal-Request-Id": request_id} if request_id else {})}
        return self.request("POST", "/v2/checkout/orders", body, headers)

    def buyer(self, path, outcome):
        form = {"Content-Type": "application/x-www-form-urlencoded"}
        return self.request("POST", path, urlencode({"outcome": outcome}), form)

    def capture(self, order_id, request_id=None):
        headers = {**self.auth, **({"PayPal-Request-Id": request_id} if request_id else {})}
        return self.request("POST", f"/v2/checkout/orders/{order_id}/capture", "{}", headers)

    def test_oauth_rejects_bad_credentials_grants_and_tokens(self):
        self.assertEqual(self.token(secret="wrong")[1]["error"], "invalid_client")
        self.assertEqual(self.token(grant_type="password")[1]["error"], "unsupported_grant_type")
        status, _, body = self.request("GET", "/v2/checkout/orders/X", headers={"Authorization": "Bearer nope"})
        self.assertEqual((status, body["error"]), (401, "invalid_token"))

    def test_order_approval_capture_and_signed_webhooks(self):
        status, _, order = self.order()
        self.assertEqual((status, order["status"]), (201, "PAYER_ACTION_REQUIRED"))
        approve = next(link["href"] for link in order["links"] if link["rel"] == "payer-action")
        self.assertEqual(approve, f"{PUBLIC}/checkoutnow?token={order['id']}")
        status, _, page = self.request("GET", approve)
        self.assertIn("500 points", page)

        status, headers, _ = self.buyer(f"/mock/checkout/{order['id']}", "completed")
        location = urlsplit(headers["Location"])
        self.assertEqual((status, location.path), (303, "/billing/paypal/return"))
        query = parse_qs(location.query)
        self.assertEqual((query["tab"], query["token"]), (["points"], [order["id"]]))
        self.assertIn("PayerID", query)
        webhook_headers, event = self.webhook("CHECKOUT.ORDER.APPROVED")
        self.assertEqual(event["resource"]["id"], order["id"])
        self.assertEqual(self.verify(webhook_headers, event), "SUCCESS")

        status, _, captured = self.capture(order["id"])
        capture = captured["purchase_units"][0]["payments"]["captures"][0]
        self.assertEqual((status, captured["status"], capture["status"]), (201, "COMPLETED", "COMPLETED"))
        self.assertEqual((capture["amount"]["value"], capture["custom_id"]), ("9.99", "order-42"))
        webhook_headers, event = self.webhook("PAYMENT.CAPTURE.COMPLETED")
        self.assertEqual(event["resource"]["supplementary_data"]["related_ids"]["order_id"], order["id"])
        self.assertEqual(self.verify(webhook_headers, event), "SUCCESS")
        self.assertEqual(self.verify(webhook_headers, event, webhook_id="WH-OTHER"), "FAILURE")
        event["resource"]["amount"]["value"] = "0.01"
        self.assertEqual(self.verify(webhook_headers, event), "FAILURE")

    def test_capture_requires_approval_and_honours_request_ids(self):
        _, _, order = self.order()
        status, _, error = self.capture(order["id"])
        self.assertEqual((status, error["name"], error["details"][0]["issue"]),
                         (422, "UNPROCESSABLE_ENTITY", "ORDER_NOT_APPROVED"))
        self.buyer(f"/mock/checkout/{order['id']}", "pending")
        self.webhook("CHECKOUT.ORDER.APPROVED")
        status, _, first = self.capture(order["id"], request_id="capture-order-42")
        self.assertEqual(status, 201)
        status, _, retry = self.capture(order["id"], request_id="capture-order-42")
        first_capture = first["purchase_units"][0]["payments"]["captures"][0]
        self.assertEqual(status, 200)
        self.assertEqual(retry["purchase_units"][0]["payments"]["captures"][0]["id"], first_capture["id"])
        self.assertEqual(first_capture["status_details"], {"reason": "PENDING_REVIEW"})
        self.webhook("PAYMENT.CAPTURE.PENDING")
        self.assertTrue(self.receiver.received.empty())
        status, _, error = self.capture(order["id"])
        self.assertEqual((status, error["details"][0]["issue"]), (422, "ORDER_ALREADY_CAPTURED"))

    def test_cancelled_buyer_and_declined_capture(self):
        _, _, order = self.order(wallet=False)
        self.assertEqual(order["status"], "CREATED")
        self.assertIn("approve", {link["rel"] for link in order["links"]})
        status, headers, _ = self.buyer(f"/mock/checkout/{order['id']}", "cancel")
        self.assertEqual(headers["Location"], f"http://localhost:18008/billing/paypal/cancel?token={order['id']}")
        _, _, unchanged = self.request("GET", f"/v2/checkout/orders/{order['id']}", headers=self.auth)
        self.assertEqual(unchanged["status"], "CREATED")
        self.buyer(f"/mock/checkout/{order['id']}", "declined")
        self.webhook("CHECKOUT.ORDER.APPROVED")
        _, _, captured = self.capture(order["id"])
        self.assertEqual(captured["purchase_units"][0]["payments"]["captures"][0]["status"], "DECLINED")
        self.webhook("PAYMENT.CAPTURE.DECLINED")

    def test_order_creation_is_idempotent_and_validated(self):
        _, _, first = self.order(request_id="create-order-42")
        status, _, repeated = self.order(request_id="create-order-42")
        self.assertEqual((status, repeated["id"]), (200, first["id"]))
        status, _, error = self.order(value="10.001")
        self.assertEqual((status, error["name"]), (400, "INVALID_REQUEST"))
        body = {"intent": "AUTHORIZE", "purchase_units": [{"amount": {"currency_code": "USD", "value": "1.00"}}]}
        status, _, _ = self.request("POST", "/v2/checkout/orders", body, self.auth)
        self.assertEqual(status, 400)

    def test_subscription_lifecycle(self):
        _, _, product = self.request("POST", "/v1/catalogs/products",
                                     {"name": "Discordia Premium", "type": "SERVICE"}, self.auth)
        self.assertRegex(product["id"], r"\APROD-[A-Z0-9]{17}\Z")
        cycle = {"frequency": {"interval_unit": "MONTH", "interval_count": 1}, "tenure_type": "REGULAR",
                 "sequence": 1, "total_cycles": 0,
                 "pricing_scheme": {"fixed_price": {"currency_code": "USD", "value": "4.99"}}}
        plan_body = {"product_id": product["id"], "name": "Premium monthly",
                     "billing_cycles": [cycle], "payment_preferences": {"auto_bill_outstanding": True}}
        status, _, plan = self.request("POST", "/v1/billing/plans", plan_body, self.auth)
        self.assertEqual((status, plan["status"]), (201, "ACTIVE"))
        self.assertRegex(plan["id"], r"\AP-[A-Z0-9]{24}\Z")
        context = {"return_url": "http://localhost:18008/premium/return",
                   "cancel_url": "http://localhost:18008/premium/cancel"}
        body = {"plan_id": plan["id"], "custom_id": "premium-user-7",
                "subscriber": {"email_address": "buyer@example.com"}, "application_context": context}
        status, _, subscription = self.request("POST", "/v1/billing/subscriptions", body, self.auth)
        self.assertEqual((status, subscription["status"]), (201, "APPROVAL_PENDING"))
        self.webhook("BILLING.SUBSCRIPTION.CREATED")
        approve = next(link["href"] for link in subscription["links"] if link["rel"] == "approve")
        self.assertIn("4.99", self.request("GET", approve)[2])

        status, headers, _ = self.buyer(f"/mock/subscriptions/{subscription['id']}", "approve")
        query = parse_qs(urlsplit(headers["Location"]).query)
        self.assertEqual((status, query["subscription_id"]), (303, [subscription["id"]]))
        self.assertEqual(query["ba_token"], [parse_qs(urlsplit(approve).query)["ba_token"][0]])
        headers, event = self.webhook("BILLING.SUBSCRIPTION.ACTIVATED")
        self.assertEqual(self.verify(headers, event), "SUCCESS")
        _, _, active = self.request("GET", f"/v1/billing/subscriptions/{subscription['id']}", headers=self.auth)
        self.assertEqual(active["status"], "ACTIVE")
        self.assertIn("next_billing_time", active["billing_info"])

        cancel_path = f"/v1/billing/subscriptions/{subscription['id']}/cancel"
        status, _, _ = self.request("POST", cancel_path, {"reason": "User asked to cancel"}, self.auth)
        self.assertEqual(status, 204)
        self.webhook("BILLING.SUBSCRIPTION.CANCELLED")
        status, _, error = self.request("POST", cancel_path, {"reason": "Again"}, self.auth)
        self.assertEqual((status, error["details"][0]["issue"]), (422, "SUBSCRIPTION_STATUS_INVALID"))

    def test_plan_rejects_unknown_products_and_trials(self):
        status, _, error = self.request("POST", "/v1/billing/plans", {"product_id": "PROD-MISSING"}, self.auth)
        self.assertEqual((status, error["name"]), (404, "RESOURCE_NOT_FOUND"))
        _, _, product = self.request("POST", "/v1/catalogs/products", {"name": "P", "type": "SERVICE"}, self.auth)
        trial = {"frequency": {"interval_unit": "DAY"}, "tenure_type": "TRIAL", "sequence": 1,
                 "pricing_scheme": {"fixed_price": {"currency_code": "USD", "value": "1.00"}}}
        body = {"product_id": product["id"], "name": "x", "billing_cycles": [trial], "payment_preferences": {}}
        status, _, _ = self.request("POST", "/v1/billing/plans", body, self.auth)
        self.assertEqual(status, 400)

    def test_resend_keeps_event_id_with_fresh_signature(self):
        _, _, order = self.order()
        self.buyer(f"/mock/checkout/{order['id']}", "completed")
        first_headers, first = self.webhook("CHECKOUT.ORDER.APPROVED")
        status, _, _ = self.request("POST", f"/mock/webhooks-events/{first['id']}/resend")
        self.assertEqual(status, 202)
        headers, event = self.webhook("CHECKOUT.ORDER.APPROVED")
        self.assertEqual(event["id"], first["id"])
        self.assertNotEqual(headers["paypal-transmission-id"], first_headers["paypal-transmission-id"])
        self.assertEqual(self.verify(headers, event), "SUCCESS")
        _, _, stored = self.request("GET", f"/v1/notifications/webhooks-events/{first['id']}", headers=self.auth)
        self.assertEqual(stored["event_type"], "CHECKOUT.ORDER.APPROVED")

    def test_buyer_page_escapes_caller_text(self):
        body = {"intent": "CAPTURE", "purchase_units": [
            {"description": "<script>x</script>", "amount": {"currency_code": "USD", "value": "1.00"}}]}
        _, _, order = self.request("POST", "/v2/checkout/orders", body, self.auth)
        _, _, page = self.request("GET", f"/checkoutnow?token={order['id']}")
        self.assertNotIn("<script>", page)

    def test_configuration_rejects_placeholders(self):
        base = {"PAYPAL_MOCK_PUBLIC_URL": PUBLIC, "PAYPAL_MOCK_CLIENT_ID": CLIENT_ID,
                "PAYPAL_MOCK_WEBHOOK_ID": WEBHOOK_ID}
        for secret in ("", "short", "replace-with-a-local-paypal-client-secret"):
            with self.assertRaises(SystemExit):
                paypal.configure({**base, "PAYPAL_MOCK_CLIENT_SECRET": secret})
        with self.assertRaises(SystemExit):
            paypal.configure({**base, "PAYPAL_MOCK_CLIENT_SECRET": SECRET, "PAYPAL_MOCK_WEBHOOK_ID": ""})
        mock = paypal.configure({**base, "PAYPAL_MOCK_CLIENT_SECRET": SECRET})
        self.assertIsNone(mock.webhooks.webhook_url)


if __name__ == "__main__":
    unittest.main()
