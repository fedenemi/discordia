"""Prove DHCP refresh through actual Compose resolution without starting services."""

import importlib.util
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location(
    "local_network", ROOT / "scripts/support/local-network.py"
)
NETWORK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(NETWORK)
A, B = "192.168.1.36", "192.168.1.43"


def adapter(address=B, interface="Wi-Fi", metric=10):
    return {"interface": interface, "address": address, "metric": metric}


class SelectionTests(unittest.TestCase):
    def test_preferred_default_route_and_explicit_interface(self):
        candidates = [adapter(metric=20), adapter("10.0.0.2", "Ethernet", 5)]
        self.assertEqual(NETWORK.select_address(candidates), "10.0.0.2")
        self.assertEqual(NETWORK.select_address(candidates, "Wi-Fi"), B)
        self.assertEqual(NETWORK.select_address(candidates, override=B), B)

    def test_ties_require_selection(self):
        with self.assertRaisesRegex(ValueError, "Ambiguous"):
            NETWORK.select_address([adapter(), adapter("10.0.0.2", "Ethernet")])

    def test_no_route_single_adapter_is_allowed(self):
        self.assertEqual(NETWORK.select_address([adapter(metric=None)]), B)

    def test_invalid_or_unowned_choices_are_rejected(self):
        for address in (
            A,
            "127.0.0.1",
            "169.254.1.1",
            "0.0.0.0",
            "224.0.0.1",
            "not-an-ip",
        ):
            with (
                self.subTest(address=address),
                self.assertRaisesRegex(ValueError, "No usable LAN"),
            ):
                NETWORK.select_address([adapter()], override=address)
        with self.assertRaisesRegex(ValueError, "No usable LAN"):
            NETWORK.select_address([])

    def test_stale_origin_replacement_preserves_custom_origin(self):
        result = NETWORK.replace_origins(
            [f"http://{A}:18008", "https://custom.example"], {A}, B, 18008
        )
        self.assertIn("https://custom.example", result)
        self.assertIn(f"http://{B}:18008", result)
        self.assertNotIn(f"http://{A}:18008", result)

    def test_dotenv_patch_preserves_other_bytes(self):
        source = "# comment\r\nSECRET='keep-this'\r\nSWITCH=false\r\nLOCAL_LAN_ENABLED=false\r\n"
        result = NETWORK.patch_settings(source, {"LOCAL_LAN_ENABLED": "true"})
        self.assertEqual(
            result, source.replace("LOCAL_LAN_ENABLED=false", "LOCAL_LAN_ENABLED=true")
        )


class ComposeRefreshTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name)
        for name in ("compose.yaml", ".env.example"):
            shutil.copyfile(ROOT / name, self.root / name)
        self.env = self.root / ".env"
        shutil.copyfile(self.root / ".env.example", self.env)
        self.environment = patch.dict(os.environ, {}, clear=True)
        # Keep only tool discovery; test settings cannot leak in from a developer shell.
        tool_path = os.environ["PATH"]
        self.environment.start()
        os.environ["PATH"] = tool_path

    def tearDown(self):
        self.environment.stop()
        self.directory.cleanup()

    def configure(self, **values):
        self.env.write_text(NETWORK.patch_settings(self.env.read_text(), values))

    def effective(self):
        settings = NETWORK.read_settings(self.env.read_text())
        files = settings["COMPOSE_FILE"].split(settings.get("COMPOSE_PATH_SEPARATOR", ":"))
        return NETWORK.compose_json(self.env, files)

    def legacy(self):
        services = {
            name: {"ports": [{"host_ip": A, "published": str(default), "target": target}]}
            for name, (_, default, target) in NETWORK.CLIENTS.items()
        }
        services["web"]["volumes"] = [
            {
                "type": "bind",
                "source": "/tmp/old.apk",
                "target": "/usr/share/nginx/html/old.apk",
                "read_only": True,
            }
        ]
        services["gateway"]["environment"] = {
            "DISCORDIA_CORS_ORIGINS": f"https://custom.example,http://{A}:18008"
        }
        for name in ("users", "servers"):
            services[name] = {
                "volumes": [
                    {
                        "type": "bind",
                        "source": f"/tmp/.env.{name}-lan-config.py",
                        "target": "/app/app/core/config.py",
                        "read_only": True,
                    }
                ],
                "environment": {
                    "CDN_PUBLIC_URL": f"http://{A}:18009"
                    + ("/server-icons" if name == "servers" else "")
                },
            }
        overlay = self.root / ".env.lan-compose.yaml"
        overlay.write_text(json.dumps({"services": services}))
        content = self.env.read_text()
        content = (
            "\n".join(
                line for line in content.splitlines() if not line.startswith("LOCAL_LAN_ENABLED=")
            )
            + "\n"
        )
        self.env.write_text(content)
        self.configure(
            COMPOSE_FILE=f"{self.root / 'compose.yaml'}:{overlay}",
            USERS_AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS=f'["http://{A}:18008","https://custom.example"]',
        )
        return overlay

    def test_dhcp_refresh_removes_a_preserves_state_and_is_idempotent(self):
        legacy = self.legacy()
        legacy_bytes = legacy.read_bytes()
        original = NETWORK.read_settings(self.env.read_text())
        NETWORK.prepare(self.root, [adapter()])
        effective = self.effective()
        NETWORK.assert_bindings(effective, B, NETWORK.read_settings(self.env.read_text()))
        for name in ("gateway", "web", "cdn"):
            self.assertEqual(
                {port["host_ip"] for port in effective["services"][name]["ports"]},
                {B, "127.0.0.1"},
            )
        self.assertEqual(
            effective["services"]["web"]["build"]["args"]["VITE_API_BASE_URL"],
            f"http://{B}:18006",
        )
        self.assertIn(
            "https://custom.example",
            effective["services"]["gateway"]["environment"]["DISCORDIA_CORS_ORIGINS"],
        )
        self.assertNotIn(
            A,
            effective["services"]["users"]["environment"]["AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS"],
        )
        self.assertEqual(
            effective["services"]["servers"]["environment"]["INVITATIONS_LANDING_URL"],
            f"http://{B}:18008/invite",
        )
        self.assertEqual(
            effective["services"]["notifications"]["environment"]["RECOVERY_EMAIL_LINK_BASE_URL"],
            f"http://{B}:18008/password-recovery",
        )
        self.assertIn(
            "/usr/share/nginx/html/old.apk",
            [mount["target"] for mount in effective["services"]["web"]["volumes"]],
        )
        self.assertNotIn(
            "/app/app/core/config.py",
            [mount["target"] for mount in effective["services"]["users"].get("volumes", [])],
        )
        self.assertEqual(legacy.read_bytes(), legacy_bytes)
        updated = NETWORK.read_settings(self.env.read_text())
        for key in (
            "USERS_DATABASE_PASSWORD",
            "INTERNAL_SERVICE_CREDENTIAL",
            "NOTIFICATIONS_UNREAD_LIVE_ENABLED",
            "USERS_AUTH_PRIVATE_KEY_PATH",
        ):
            self.assertEqual(updated[key], original[key])
        before = self.env.read_bytes()
        NETWORK.prepare(self.root, [adapter()])
        self.assertEqual(before, self.env.read_bytes())
        NETWORK.prepare(self.root, [adapter("192.168.1.44")])
        NETWORK.assert_bindings(self.effective(), "192.168.1.44", updated)

    def test_loopback_default_and_mode_rollback(self):
        NETWORK.prepare(self.root, [])
        NETWORK.assert_bindings(self.effective(), "127.0.0.1", {})
        self.configure(LOCAL_LAN_ENABLED="true")
        NETWORK.prepare(self.root, [adapter()])
        self.configure(LOCAL_LAN_ENABLED="false")
        NETWORK.prepare(self.root, [])
        effective = self.effective()
        NETWORK.assert_bindings(effective, "127.0.0.1", {})
        self.assertEqual(effective["services"]["users"]["environment"]["CDN_ALLOWED_LAN_IPV4"], "")

    def test_custom_ports_and_preserved_switches(self):
        self.configure(
            LOCAL_LAN_ENABLED="true",
            GATEWAY_HOST_PORT="19006",
            WEB_HOST_PORT="19008",
            CDN_HOST_PORT="19009",
        )
        NETWORK.prepare(self.root, [adapter()])
        model = self.effective()
        self.assertEqual(
            model["services"]["users"]["environment"]["CDN_PUBLIC_URL"],
            f"http://{B}:19009",
        )
        self.assertEqual(
            model["services"]["servers"]["environment"]["INVITATIONS_LANDING_URL"],
            f"http://{B}:19008/invite",
        )

    def test_user_overlay_with_network_prefix_is_preserved(self):
        directory = self.root / ".local"
        directory.mkdir()
        overlay = directory / "network-custom.json"
        content = json.dumps(
            {"services": {"users": {"environment": {"AUTH_CLOCK_SKEW_SECONDS": "17"}}}}
        )
        overlay.write_text(content)
        self.configure(COMPOSE_FILE=f"{self.root / 'compose.yaml'}:{overlay}")
        NETWORK.prepare(self.root, [])
        self.assertEqual(
            self.effective()["services"]["users"]["environment"]["AUTH_CLOCK_SKEW_SECONDS"], "17"
        )
        self.assertEqual(overlay.read_text(), content)

    def test_shell_only_compose_files_and_separator_survive_next_startup(self):
        overlay = self.root / "custom.json"
        overlay.write_text(
            json.dumps({"services": {"users": {"environment": {"AUTH_CLOCK_SKEW_SECONDS": "17"}}}})
        )
        with patch.dict(
            os.environ,
            {
                "COMPOSE_FILE": f"{self.root / 'compose.yaml'};{overlay}",
                "COMPOSE_PATH_SEPARATOR": ";",
            },
        ):
            NETWORK.prepare(self.root, [])
        NETWORK.prepare(self.root, [])
        self.assertEqual(
            self.effective()["services"]["users"]["environment"]["AUTH_CLOCK_SKEW_SECONDS"], "17"
        )

    def test_failure_does_not_modify_environment_or_legacy(self):
        legacy = self.legacy()
        original = self.env.read_bytes()
        overlay = legacy.read_bytes()
        with self.assertRaisesRegex(ValueError, "No usable LAN"):
            NETWORK.prepare(self.root, [])
        self.assertEqual(self.env.read_bytes(), original)
        self.assertEqual(legacy.read_bytes(), overlay)

    def test_broad_data_bind_and_unknown_config_mount_are_rejected(self):
        self.configure(DATA_BIND_ADDRESS="0.0.0.0")
        before = self.env.read_bytes()
        with self.assertRaisesRegex(ValueError, "loopback-only"):
            NETWORK.prepare(self.root, [])
        self.assertEqual(self.env.read_bytes(), before)
        self.configure(DATA_BIND_ADDRESS="127.0.0.1")
        legacy = self.legacy()
        model = json.loads(legacy.read_text())
        model["services"]["users"]["volumes"][0]["source"] = "/tmp/custom-config.py"
        legacy.write_text(json.dumps(model))
        with self.assertRaisesRegex(ValueError, "Unknown service"):
            NETWORK.prepare(self.root, [adapter()])


if __name__ == "__main__":
    unittest.main()
