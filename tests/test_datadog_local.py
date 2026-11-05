"""Exercise real HTTP intake and signed iframe access without Datadog or a browser."""

import hashlib
import hmac
import http.client
import importlib.util
import json
import re
import secrets
import subprocess
import sys
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "observability/datadog-local"))
server = importlib.import_module("server")
LocalMetrics = importlib.import_module("store").LocalMetrics

CREDENTIAL = "e" * 64
SPEC = importlib.util.spec_from_file_location(
    "prepare_local", ROOT / "scripts/support/prepare-datadog-local.py"
)
PREPARE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PREPARE)


def grant(nonce=None, timestamp=None):
    nonce = nonce or secrets.token_hex(16)
    timestamp = str(int(time.time()) if timestamp is None else timestamp)
    token = hmac.new(
        CREDENTIAL.encode(), f"{nonce}|{timestamp}".encode(), hashlib.sha256
    ).hexdigest()
    return "/dash/local?" + urlencode(dict(token=token, nonce=nonce, ts=timestamp))


class EmulatorTests(unittest.TestCase):
    def setUp(self):
        self.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        self.http.metrics = LocalMetrics(CREDENTIAL, "development")
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.close)

    def close(self):
        self.http.shutdown()
        self.http.server_close()
        self.thread.join(timeout=2)

    def request(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection(*self.http.server_address, timeout=3)
        try:
            connection.request(method, path, body, headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def payload(self, value=7):
        today = datetime.now(timezone.utc).replace(
            hour=0, minute=0, second=0, microsecond=0
        )
        return {
            "series": [
                {
                    "metric": "discordia.usage.active_users_daily",
                    "type": 3,
                    "tags": ["service:discordia-users", "env:development"],
                    "points": [{"timestamp": int(today.timestamp()), "value": value}],
                }
            ]
        }

    def test_intake_replaces_snapshots_and_keeps_metrics_private(self):
        self.assertEqual(self.request("GET", "/api/metrics")[0], 403)
        payload = self.payload()
        self.assertEqual(
            self.request("POST", "/api/v2/series", json.dumps(payload))[0], 403
        )
        for value in [7, 7, 9, 6]:
            response = self.request(
                "POST",
                "/api/v2/series",
                json.dumps(self.payload(value)),
                {"DD-API-KEY": CREDENTIAL},
            )
            self.assertEqual(response[0], 202)
        status, headers, html = self.request("GET", grant())
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertNotIn(CREDENTIAL.encode(), html)
        self.assertNotIn(b"__SESSION__", html)
        token = re.search(rb'data-session="([^"]+)"', html)[1].decode()
        status, _, data = self.request(
            "GET", "/api/metrics", headers={"Authorization": "Bearer " + token}
        )
        self.assertEqual(status, 200)
        points = json.loads(data)["discordia.usage.active_users_daily"]
        self.assertEqual(len(points), 1)
        self.assertEqual(points[0]["value"], 6)
        self.assertEqual(self.request("GET", "/dashboard.js")[0], 200)
        self.assertIn(b"createElementNS", self.request("GET", "/dashboard.js")[2])
        with patch("store.time.time", return_value=time.time() + 1801):
            self.assertEqual(
                self.request(
                    "GET", "/api/metrics", headers={"Authorization": "Bearer " + token}
                )[0],
                403,
            )

    def test_grants_are_signed_expiring_and_atomically_single_use(self):
        url = grant()
        with ThreadPoolExecutor(max_workers=2) as executor:
            statuses = list(
                executor.map(lambda _: self.request("GET", url)[0], range(2))
            )
        self.assertEqual(sorted(statuses), [200, 403])
        self.assertEqual(
            self.request("GET", grant(timestamp=int(time.time()) - 1801))[0], 403
        )
        self.assertEqual(
            self.request("GET", grant(timestamp=int(time.time()) + 60))[0], 403
        )
        self.assertEqual(
            self.request("GET", grant().replace("token=", "token=bad"))[0], 403
        )
        self.assertEqual(self.request("GET", "/dash/local")[0], 403)
        self.assertEqual(
            self.request("GET", grant().replace("token=", "token=%C3%A9"))[0], 403
        )
        self.assertEqual(self.request("GET", grant() + "&nonce=duplicate")[0], 403)
        self.assertEqual(
            self.request(
                "GET", "/api/metrics", headers={"Authorization": "Bearer invalid"}
            )[0],
            403,
        )

    def test_malformed_and_identifying_points_are_rejected_atomically(self):
        for change in [
            lambda item: item.update(resources=[{"name": "private-user"}]),
            lambda item: item.update(tags=["user:private"]),
            lambda item: item["points"][0].update(value=-1),
            lambda item: item["points"][0].update(value=True),
            lambda item: item["points"][0].update(timestamp=1),
            lambda item: item["points"][0].update(value=float("nan")),
        ]:
            payload = self.payload()
            change(payload["series"][0])
            self.assertEqual(
                self.request(
                    "POST",
                    "/api/v2/series",
                    json.dumps(payload),
                    {"DD-API-KEY": CREDENTIAL},
                )[0],
                400,
            )
        self.assertEqual(
            self.request(
                "POST", "/api/v2/series", "x" * 65537, {"DD-API-KEY": CREDENTIAL}
            )[0],
            400,
        )
        self.assertFalse(self.http.metrics._points)

    def test_non_development_startup_and_missing_credentials_are_rejected(self):
        for environment in ["production", "render", "test", "staging", ""]:
            with self.assertRaises(ValueError):
                LocalMetrics(CREDENTIAL, environment)
        with self.assertRaises(ValueError):
            LocalMetrics("", "development")

    def test_generated_key_is_private_reused_and_never_a_committed_default(self):
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "local-key"
            key = PREPARE.prepare(path)
            self.assertRegex(key, r"^[0-9a-f]{64}$")
            self.assertEqual(PREPARE.prepare(path), key)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)


class ComposeTests(unittest.TestCase):
    def test_emulator_is_absent_by_default_and_opt_in_preserves_private_wiring(self):
        import os

        environment = os.environ | {"DATADOG_LOCAL_CREDENTIAL": CREDENTIAL}
        command = [
            "docker",
            "compose",
            "--env-file",
            ".env.example",
            "-f",
            "compose.yaml",
        ]
        base = json.loads(
            subprocess.check_output(
                command + ["config", "--format", "json"], cwd=ROOT, env=environment
            )
        )
        self.assertNotIn("datadog-emulator", base["services"])
        local = json.loads(
            subprocess.check_output(
                command
                + [
                    "-f",
                    "compose.datadog-local.yaml",
                    "--profile",
                    "datadog-local",
                    "config",
                    "--format",
                    "json",
                ],
                cwd=ROOT,
                env=environment,
            )
        )
        emulator = local["services"]["datadog-emulator"]
        self.assertEqual(emulator["ports"][0]["host_ip"], "127.0.0.1")
        self.assertEqual(emulator["profiles"], ["datadog-local"])
        owners = {"users", "servers", "communications", "communications-replica"}
        for name, service in local["services"].items():
            settings = service.get("environment", {})
            if name in owners:
                self.assertEqual(settings["DATADOG_LOCAL_EMULATOR_ENABLED"], "true")
                self.assertEqual(settings["DATADOG_API_KEY"], CREDENTIAL)
            elif name != "datadog-emulator":
                self.assertNotIn(CREDENTIAL, settings.values())
        self.assertEqual(
            local["services"]["users"]["environment"]["DATADOG_EMBED_CREDENTIAL"],
            CREDENTIAL,
        )


if __name__ == "__main__":
    unittest.main()
