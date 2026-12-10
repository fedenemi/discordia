"""Regressions for the disposable icon assertion's contexts, URLs, and isolation.

These tests inspect generated fixtures and resolve network names with Compose
without starting containers or contacting a provider. Runtime acceptance remains
the Gateway assertion's responsibility.
"""

import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

PROBE_PATH = Path(__file__).parents[1] / "scripts/support/server-icon-probe.py"
SPEC = importlib.util.spec_from_file_location("server_icon_probe", PROBE_PATH)
assert SPEC is not None and SPEC.loader is not None
probe = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(probe)


class ServerIconComposeFixtureTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.workspace = Path(self.temporary.name) / "discordia"
        self.worktrees = self.workspace / "discordia-worktrees/DIS-265"
        self.infra = self.worktrees / "discordia-infra"
        for path in (
            self.workspace / "discordia-users",
            self.workspace / "discordia-servers",
            self.worktrees / "discordia-servers",
            self.infra / "local-cdn",
        ):
            path.mkdir(parents=True, exist_ok=True)
        self.source = Path(self.temporary.name) / "base.json"
        self.target = Path(self.temporary.name) / "generated.json"
        self.state = Path(self.temporary.name) / "state"
        self.state.mkdir()
        self.config = {
            "services": {
                "users": {
                    "build": {"context": str(self.worktrees / "discordia-users")},
                    "environment": {},
                },
                "servers": {
                    "build": {"context": str(self.worktrees / "discordia-servers")},
                    "environment": {"RABBITMQ_HOST": "rabbitmq-test"},
                    "volumes": [],
                },
                "cdn": {"build": {"context": str(self.infra / "local-cdn")}},
                "identity-echo": {
                    "networks": {"default": {"aliases": ["servers"]}},
                },
            },
            "volumes": {},
        }
        self.source.write_text(json.dumps(self.config))

    def generate(self, mapping=""):
        probe.prepare_compose(
            [
                str(self.source),
                str(self.target),
                str(self.infra),
                str(self.state),
                str(mapping),
            ]
        )
        return json.loads(self.target.read_text())

    def test_without_map_keeps_cdn_local_and_selects_the_server_worktree(self):
        services = self.generate()["services"]
        self.assertEqual(
            services["cdn"]["build"]["context"],
            str((self.infra / "local-cdn").resolve()),
        )
        self.assertEqual(
            services["users"]["build"]["context"],
            str((self.workspace / "discordia-users").resolve()),
        )
        self.assertEqual(
            services["servers"]["build"]["context"],
            str((self.worktrees / "discordia-servers").resolve()),
        )

    def test_explicit_map_selects_the_requested_dependency_context(self):
        selected = Path(self.temporary.name) / "selected-servers"
        selected.mkdir()
        mapping = Path(self.temporary.name) / "contexts.json"
        mapping.write_text(json.dumps({"discordia-servers": str(selected)}))
        services = self.generate(mapping)["services"]
        self.assertEqual(services["servers"]["build"]["context"], str(selected.resolve()))
        self.assertEqual(
            services["cdn"]["build"]["context"],
            str((self.infra / "local-cdn").resolve()),
        )

    def test_users_base_urls_and_servers_route_urls_have_separate_contracts(self):
        services = self.generate()["services"]
        users = services["users"]["environment"]
        servers = services["servers"]["environment"]
        self.assertEqual(users["CDN_UPLOAD_URL"], "http://cdn:8000/")
        self.assertEqual(users["CDN_PUBLIC_URL"], "http://127.0.0.1/")
        self.assertEqual(servers["CDN_UPLOAD_URL"], "http://cdn:8000/upload")
        self.assertEqual(servers["CDN_PUBLIC_URL"], "http://cdn:8000/server-icons")
        self.assertEqual(users["CDN_UPLOAD_CREDENTIAL"], servers["CDN_UPLOAD_CREDENTIAL"])
        self.assertEqual(users["CLOUDINARY_API_SECRET"], "")
        self.assertEqual(servers["CLOUDINARY_API_SECRET"], "")
        self.assertNotIn("RABBITMQ_HOST", servers)
        self.assertEqual(services["cdn"]["ports"][0]["published"], "0")
        self.assertEqual(services["cdn"]["ports"][0]["host_ip"], "127.0.0.1")

    def test_allocated_origin_port_changes_only_the_users_public_base(self):
        before = self.generate()
        probe.set_public_origin_port([str(self.target), "32768"])
        after = json.loads(self.target.read_text())
        self.assertEqual(
            after["services"]["users"]["environment"]["CDN_PUBLIC_URL"],
            "http://127.0.0.1:32768/",
        )
        before["services"]["users"]["environment"]["CDN_PUBLIC_URL"] = (
            "http://127.0.0.1:32768/"
        )
        self.assertEqual(after, before)

    def test_refuses_shared_external_volumes(self):
        self.config["volumes"]["shared"] = {"external": True}
        self.source.write_text(json.dumps(self.config))
        with self.assertRaisesRegex(ValueError, "external volumes"):
            self.generate()

    def test_resolved_network_names_belong_to_each_temporary_project(self):
        self.config["name"] = "discordia-test"
        self.config["networks"] = {"default": {"name": "discordia-test_default"}}
        self.config["services"]["identity-echo"]["image"] = "python:3.13-slim"
        self.config["services"]["servers-migrations-test"] = {"image": "postgres:17.9-bookworm"}
        self.source.write_text(json.dumps(self.config))
        self.generate()
        resolved_names = []
        for project in ("dis265-icons-isolation-first", "dis265-icons-isolation-second"):
            with self.subTest(project=project):
                result = subprocess.run(
                    [
                        "docker",
                        "compose",
                        "--project-name",
                        project,
                        "--file",
                        str(self.target),
                        "config",
                        "--format",
                        "json",
                    ],
                    cwd=self.infra,
                    check=True,
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                network = json.loads(result.stdout)["networks"]["default"]
                resolved_names.append(network["name"])
                self.assertEqual(network["name"], f"{project}_default")
                self.assertNotEqual(network["name"], "discordia-test_default")
                self.assertFalse(network.get("external", False))
        self.assertEqual(len(set(resolved_names)), 2)
        self.assertEqual(json.loads(self.source.read_text()), self.config)

    def test_refuses_shared_external_networks(self):
        for key in ("default", "shared"):
            with self.subTest(network=key):
                self.config["networks"] = {
                    key: {"name": "discordia-test_default", "external": True}
                }
                self.source.write_text(json.dumps(self.config))
                with self.assertRaisesRegex(ValueError, "external networks"):
                    self.generate()
                self.assertFalse(self.target.exists())
                self.assertEqual(json.loads(self.source.read_text()), self.config)


if __name__ == "__main__":
    unittest.main()
