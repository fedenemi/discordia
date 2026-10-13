"""Prove stable host listeners and address refresh through actual Compose resolution."""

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


class SettingsTests(unittest.TestCase):
    def test_stale_origin_replacement_preserves_custom_origin(self):
        result = NETWORK.replace_origins(
            [f"http://{A}:18008", "https://custom.example"], {A}, 18008
        )
        self.assertIn("https://custom.example", result)
        self.assertIn("http://localhost:18008", result)
        self.assertIn("http://127.0.0.1:18008", result)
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
        self.address_patch = patch.object(NETWORK, "host_ipv4", return_value=B)
        self.address = self.address_patch.start()

    def tearDown(self):
        self.address_patch.stop()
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

    def test_legacy_lan_rollback_preserves_state_and_is_idempotent(self):
        legacy = self.legacy()
        legacy_bytes = legacy.read_bytes()
        original = NETWORK.read_settings(self.env.read_text())
        NETWORK.prepare(self.root)
        effective = self.effective()
        NETWORK.assert_bindings(effective, NETWORK.read_settings(self.env.read_text()))
        for name in ("gateway", "web", "cdn"):
            self.assertEqual(
                {port["host_ip"] for port in effective["services"][name]["ports"]},
                {"0.0.0.0"},
            )
        self.assertEqual(
            effective["services"]["web"]["build"]["args"]["VITE_API_BASE_URL"],
            "http://localhost:18006",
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
            f"http://localhost:18008/invite",
        )
        self.assertEqual(
            effective["services"]["notifications"]["environment"]["RECOVERY_EMAIL_LINK_BASE_URL"],
            f"http://localhost:18008/password-recovery",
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
        NETWORK.prepare(self.root)
        self.assertEqual(before, self.env.read_bytes())
        self.address.return_value = "192.168.1.44"
        state = NETWORK.prepare(self.root)
        self.assertEqual(state["mobile_api"], "http://192.168.1.44:18006")
        self.assertEqual(state["cdn"], "http://192.168.1.44:18009")
        NETWORK.assert_bindings(self.effective(), updated)

    def test_host_listeners_ignore_obsolete_lan_settings(self):
        NETWORK.prepare(self.root)
        NETWORK.assert_bindings(self.effective(), {})
        self.configure(LOCAL_LAN_ENABLED="invalid", LOCAL_LAN_INTERFACE="missing", LOCAL_LAN_IP_OVERRIDE=A)
        NETWORK.prepare(self.root)
        NETWORK.prepare(self.root)
        effective = self.effective()
        NETWORK.assert_bindings(effective, {})
        self.assertEqual(effective["services"]["users"]["environment"]["CDN_ALLOWED_LAN_IPV4"], B)

    def test_custom_ports_and_preserved_switches(self):
        self.configure(
            LOCAL_LAN_ENABLED="true",
            GATEWAY_HOST_PORT="19006",
            WEB_HOST_PORT="19008",
            CDN_HOST_PORT="19009",
        )
        NETWORK.prepare(self.root)
        model = self.effective()
        self.assertEqual(
            model["services"]["users"]["environment"]["CDN_PUBLIC_URL"],
            f"http://{B}:19009",
        )
        self.assertEqual(
            model["services"]["servers"]["environment"]["INVITATIONS_LANDING_URL"],
            f"http://localhost:19008/invite",
        )

    def test_generated_lan_overlay_is_replaced_with_stable_listeners(self):
        directory = self.root / ".local"
        directory.mkdir()
        services = {
            name: {"ports": [
                {"host_ip": host, "published": str(default), "target": target}
                for host in ("127.0.0.1", A)
            ]}
            for name, (_, default, target) in NETWORK.CLIENTS.items()
        }
        services["users"] = {"environment": {
            "CDN_PUBLIC_URL": f"http://{A}:18009", "CDN_ALLOWED_LAN_IPV4": A,
        }}
        overlay = NETWORK.publish_overlay(directory, {"services": services}, "network")
        self.configure(COMPOSE_FILE=f"{self.root / 'compose.yaml'}:{overlay}",
                       LOCAL_LAN_ENABLED="true", LOCAL_LAN_IP_OVERRIDE=A)
        with patch.dict(os.environ, {"LOCAL_LAN_ENABLED": "true"}):
            state = NETWORK.prepare(self.root)
        self.assertEqual(state["gateway"], "http://localhost:18006")
        self.assertEqual(state["mobile_api"], f"http://{B}:18006")
        self.assertNotIn("LOCAL_LAN_ENABLED", NETWORK.read_settings(self.env.read_text()))
        model = self.effective()
        NETWORK.assert_bindings(model, {})
        self.assertEqual(model["services"]["users"]["environment"]["CDN_ALLOWED_LAN_IPV4"], B)
        cookies = json.loads(model["services"]["users"]["environment"]["AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS"])
        self.assertIn("http://localhost:18008", cookies)
        self.assertIn("http://127.0.0.1:18008", cookies)
        self.assertTrue(overlay.exists())

    def test_user_overlay_with_network_prefix_is_preserved(self):
        directory = self.root / ".local"
        directory.mkdir()
        overlay = directory / "network-custom.json"
        content = json.dumps(
            {"services": {"users": {"environment": {"AUTH_CLOCK_SKEW_SECONDS": "17"}}}}
        )
        overlay.write_text(content)
        self.configure(COMPOSE_FILE=f"{self.root / 'compose.yaml'}:{overlay}")
        NETWORK.prepare(self.root)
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
            NETWORK.prepare(self.root)
        NETWORK.prepare(self.root)
        self.assertEqual(
            self.effective()["services"]["users"]["environment"]["AUTH_CLOCK_SKEW_SECONDS"], "17"
        )

    def test_missing_host_address_does_not_modify_environment(self):
        original = self.env.read_bytes()
        self.address.side_effect = ValueError("No usable physical host IPv4")
        with self.assertRaisesRegex(ValueError, "No usable physical"):
            NETWORK.prepare(self.root)
        self.assertEqual(self.env.read_bytes(), original)

    def test_invalid_port_does_not_modify_environment_or_legacy(self):
        legacy = self.legacy()
        self.configure(GATEWAY_HOST_PORT="0")
        original = self.env.read_bytes()
        overlay = legacy.read_bytes()
        with self.assertRaisesRegex(ValueError, "Unrecognized legacy"):
            NETWORK.prepare(self.root)
        self.assertEqual(self.env.read_bytes(), original)
        self.assertEqual(legacy.read_bytes(), overlay)

    def test_broad_data_bind_and_unknown_config_mount_are_rejected(self):
        self.configure(DATA_BIND_ADDRESS="0.0.0.0")
        before = self.env.read_bytes()
        with self.assertRaisesRegex(ValueError, "loopback-only"):
            NETWORK.prepare(self.root)
        self.assertEqual(self.env.read_bytes(), before)
        self.configure(DATA_BIND_ADDRESS="127.0.0.1")
        legacy = self.legacy()
        model = json.loads(legacy.read_text())
        model["services"]["users"]["volumes"][0]["source"] = "/tmp/custom-config.py"
        legacy.write_text(json.dumps(model))
        with self.assertRaisesRegex(ValueError, "Unknown service"):
            NETWORK.prepare(self.root)


if __name__ == "__main__":
    unittest.main()
