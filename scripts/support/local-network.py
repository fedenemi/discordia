"""Refresh only the local startup network contract before Docker builds anything.

Discovery belongs to the host, including Windows adapters when called from WSL.
Compose remains the YAML/interpolation authority. A generated overlay owns the
three client listeners and derived public URLs; unrelated overrides and secrets
remain in the user's environment. Legacy Python mounts are removed from a copied
overlay, never edited or treated as current service source.
"""

import argparse
import copy
import hashlib
import ipaddress
import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

CLIENTS = {
    "gateway": ("GATEWAY_HOST_PORT", 18006, 8000),
    "web": ("WEB_HOST_PORT", 18008, 8080),
    "cdn": ("CDN_HOST_PORT", 18009, 8000),
}
DEFAULT_ORIGINS = [
    f"http://{host}:{port}"
    for port in (8081, 5173, 18007, 18008)
    for host in ("localhost", "127.0.0.1")
]


def run_json(command):
    """Capture configuration privately; raw Compose errors can include secrets.

    Emit only the failed operation. Never print the expanded environment, command
    payload, or stderr; callers can inspect private files locally if necessary.
    """
    result = subprocess.run(command, capture_output=True, text=True, timeout=60, check=False)
    if result.returncode:
        raise ValueError(
            f"Local network preparation failed in {command[0]}; check its local configuration."
        )
    return json.loads(result.stdout.lstrip("\ufeff"))


def usable(address):
    """Exclude addresses which cannot represent a unicast LAN client endpoint."""
    try:
        value = ipaddress.IPv4Address(address)
    except ipaddress.AddressValueError:
        return False
    return not (
        value.is_loopback
        or value.is_link_local
        or value.is_multicast
        or value.is_unspecified
        or value.is_reserved
    )


def discover():
    """Find real host adapters; WSL addresses are never Windows LAN candidates.

    Route metrics choose the default adapter. Physical adapter filtering avoids
    Hyper-V, WSL and VPN interfaces; ownership is rechecked on every startup.
    """
    if "microsoft" in Path("/proc/sys/kernel/osrelease").read_text().lower():
        script = """$ErrorActionPreference='Stop'; $rows=@();
        Get-NetAdapter -Physical | Where-Object Status -eq 'Up' | ForEach-Object {
          $adapter=$_; $routes=@(Get-NetRoute -InterfaceIndex $adapter.ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue);
          $iface=Get-NetIPInterface -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4;
          Get-NetIPAddress -InterfaceIndex $adapter.ifIndex -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object AddressState -eq 'Preferred' | ForEach-Object {
              $metric=$null; if($routes.Count){ $metric=($routes.RouteMetric | Measure-Object -Minimum).Minimum+$iface.InterfaceMetric }
              $rows += @{interface=$adapter.Name;address=$_.IPAddress;metric=$metric}
            }
        }; ConvertTo-Json -InputObject @($rows) -Compress"""
        return run_json(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script])
    addresses = run_json(["ip", "-j", "address", "show", "up"])
    routes = run_json(["ip", "-j", "route", "show", "default"])
    candidates = []
    for interface in addresses:
        name = interface["ifname"]
        device = Path("/sys/class/net") / name / "device"
        if not device.exists() or "LOOPBACK" in interface.get("flags", []):
            continue
        metrics = [route.get("metric", 0) for route in routes if route.get("dev") == name]
        for address in interface.get("addr_info", []):
            if address.get("family") == "inet" and address.get("scope") == "global":
                candidates.append(
                    {
                        "interface": name,
                        "address": address["local"],
                        "metric": min(metrics) if metrics else None,
                    }
                )
    return candidates


def select_address(candidates, interface="", override=""):
    """Prefer the OS route, requiring explicit resolution of remaining ties.

    An override is not trusted merely because it parses: it must belong to an
    eligible active host adapter. A persisted interface survives DHCP changes.
    """
    candidates = [item for item in candidates if usable(item["address"])]
    if interface:
        candidates = [item for item in candidates if item["interface"] == interface]
    if override:
        candidates = [
            item for item in candidates if item["address"] == override and usable(override)
        ]
    if not candidates:
        raise ValueError(
            "No usable LAN address matches. Connect a physical adapter and check LOCAL_LAN_INTERFACE / LOCAL_LAN_IP_OVERRIDE, or set LOCAL_LAN_ENABLED=false."
        )
    routed = [item for item in candidates if item.get("metric") is not None]
    if routed and not override:
        metric = min(item["metric"] for item in routed)
        candidates = [item for item in routed if item["metric"] == metric]
    unique = {item["address"] for item in candidates}
    if len(unique) != 1:
        choices = ", ".join(f"{item['interface']}={item['address']}" for item in candidates)
        raise ValueError(
            f"Ambiguous LAN selection ({choices}). Set LOCAL_LAN_INTERFACE or LOCAL_LAN_IP_OVERRIDE."
        )
    return unique.pop()


def read_settings(content):
    """Read simple dotenv selections without sourcing executable shell content.

    Compose is still responsible for interpolation. Leave every unrelated line
    byte-for-byte intact when patching the small owned setting set.
    """
    settings = {}
    for line in content.splitlines():
        name, separator, value = line.partition("=")
        if separator and not name.lstrip().startswith("#"):
            settings[name.strip()] = value.strip().strip("\"'")
    return settings


def patch_settings(content, updates):
    """Change only owned selections, preserving unrelated values and comments.

    Update every occurrence of an owned key so duplicates cannot retain a stale
    selection. Append new keys without reserializing the private environment;
    completing its final line may require one newline.
    """
    lines = content.splitlines(keepends=True)
    found = set()
    ending = "\r\n" if "\r\n" in content else "\n"
    for index, line in enumerate(lines):
        name = line.partition("=")[0].strip()
        if name in updates:
            lines[index] = f"{name}={updates[name]}{ending}"
            found.add(name)
    if lines and not lines[-1].endswith("\n"):
        lines[-1] += ending
    lines.extend(f"{name}={value}{ending}" for name, value in updates.items() if name not in found)
    return "".join(lines)


def compose_json(env_file, files, raw=False):
    """Delegate YAML parsing and effective configuration to the installed Compose.

    Raw overlay parsing keeps interpolation and relative bind paths intact.
    This avoids committing frozen credentials or new YAML parser dependencies.
    """
    command = ["docker", "compose", "--env-file", str(env_file)]
    for file in files:
        command += ["-f", str(file)]
    command += ["config", "--format", "json"]
    if raw:
        command += [
            "--no-normalize",
            "--no-interpolate",
            "--no-env-resolution",
            "--no-path-resolution",
            "--no-consistency",
        ]
    return run_json(command)


def strip_legacy(model, settings):
    """Remove only the recognized historical LAN contract from a copied overlay.

    Refuse mismatched listeners and unknown config.py replacements. APK mounts,
    feature settings and other overrides survive; the original file is retained
    for rollback rather than rewritten.
    """
    model = copy.deepcopy(model)
    services = model.get("services", {})
    addresses = set()
    for service, (setting, default, target) in CLIENTS.items():
        ports = services.get(service, {}).get("ports", [])
        if (
            len(ports) != 1
            or ports[0].get("target") != target
            or str(ports[0].get("published")) != settings.get(setting, str(default))
        ):
            raise ValueError(
                "Unrecognized legacy LAN listeners; migrate the overlay manually before startup."
            )
        addresses.add(ports[0].get("host_ip"))
        del services[service]["ports"]
    if len(addresses) != 1 or not usable(next(iter(addresses))):
        raise ValueError("Legacy LAN overlay has inconsistent addresses; migration stopped.")
    for service in ("users", "servers"):
        entry = services.get(service, {})
        for mount in entry.get("volumes", []):
            if (
                mount.get("target") == "/app/app/core/config.py"
                and Path(mount.get("source", "")).name != f".env.{service}-lan-config.py"
            ):
                raise ValueError("Unknown service configuration mount; migration stopped.")
        entry["volumes"] = [
            mount
            for mount in entry.get("volumes", [])
            if mount.get("target") != "/app/app/core/config.py"
        ]
        entry.get("environment", {}).pop("CDN_PUBLIC_URL", None)
    services.get("gateway", {}).get("environment", {}).pop("DISCORDIA_CORS_ORIGINS", None)
    return model, addresses


def replace_origins(origins, stale, address, web_port):
    """Replace exact managed Web origins without widening custom authorities.

    Never rewrite URL substrings or borrow Gateway's broader development list
    for cookie authority. Retain localhost only if it was already allowed;
    add the selected LAN origin and loopback entry explicitly.
    """
    managed = {f"http://{host}:{web_port}" for host in stale | {"127.0.0.1", "localhost", address}}
    retained = [origin for origin in origins if origin not in managed]
    loopback = [f"http://127.0.0.1:{web_port}"]
    if f"http://localhost:{web_port}" in origins:
        loopback.append(f"http://localhost:{web_port}")
    return list(
        dict.fromkeys(
            retained
            + loopback
            + ([f"http://{address}:{web_port}"] if address != "127.0.0.1" else [])
        )
    )


def network_overlay(settings, address, stale, effective):
    """Own client bindings and URL derivation, leaving private DNS and data intact."""
    ports = {
        service: int(settings.get(name, default)) for service, (name, default, _) in CLIENTS.items()
    }
    if any(port < 1 or port > 65535 for port in ports.values()):
        raise ValueError("Client host ports must be between 1 and 65535.")
    services = {}
    for service, (_, _, target) in CLIENTS.items():
        hosts = ["127.0.0.1"] + ([address] if address != "127.0.0.1" else [])
        services[service] = {
            "ports": [
                {"host_ip": host, "published": str(ports[service]), "target": target}
                for host in hosts
            ]
        }
    web = f"http://{address}:{ports['web']}"
    gateway = f"http://{address}:{ports['gateway']}"
    cdn = f"http://{address}:{ports['cdn']}"
    lan = address if address != "127.0.0.1" else ""
    origins, cookies = browser_origins(effective, stale, address, ports["web"])
    services["gateway"]["environment"] = {"DISCORDIA_CORS_ORIGINS": ",".join(origins)}
    services["web"]["build"] = {"args": {"VITE_API_BASE_URL": gateway}}
    services["users"] = {
        "environment": {
            "CDN_PUBLIC_URL": cdn,
            "CDN_ALLOWED_LAN_IPV4": lan,
            "AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS": json.dumps(
                cookies,
                separators=(",", ":"),
            ),
        }
    }
    services["servers"] = {
        "environment": {
            "CDN_PUBLIC_URL": cdn + "/server-icons",
            "CDN_ALLOWED_LAN_IPV4": lan,
            "INVITATIONS_ALLOWED_LAN_IPV4": lan,
            "INVITATIONS_LANDING_URL": web + "/invite",
        }
    }
    services["notifications"] = {
        "environment": {"RECOVERY_EMAIL_LINK_BASE_URL": web + "/password-recovery"}
    }
    return {"services": services}, {"address": address, "gateway": gateway, "web": web, "cdn": cdn}


def browser_origins(effective, stale, address, port):
    """Preserve exact custom browser authorities while replacing the LAN origin.

    Gateway's development defaults come from its maintained entrypoint. Cookie
    authorities come from Users' effective configuration, which is narrower;
    never reuse the Gateway list as ambient-cookie authority.
    """
    environment = effective["services"]["gateway"].get("environment", {})
    origins = environment.get("DISCORDIA_CORS_ORIGINS", ",".join(DEFAULT_ORIGINS)).split(",")
    cookies = json.loads(
        effective["services"]["users"]["environment"]["AUTH_REFRESH_COOKIE_ALLOWED_ORIGINS"]
    )
    if not isinstance(cookies, list) or any(not isinstance(origin, str) for origin in cookies):
        raise ValueError("Users refresh cookie origins must be a JSON array of exact origins.")
    return replace_origins(origins, stale, address, port), replace_origins(
        cookies, stale, address, port
    )


def assert_bindings(model, address, settings):
    """Reject inherited broad or stale listeners before build/start.

    Compose merges ports by host address, so simply appending a new overlay does
    not remove a stale binding. Validate the final model, not only YAML syntax.
    """
    for name, service in model["services"].items():
        ports = service.get("ports", [])
        if name in CLIENTS:
            setting, default, target = CLIENTS[name]
            expected = {("127.0.0.1", str(settings.get(setting, default)), target)}
            if address != "127.0.0.1":
                expected.add((address, str(settings.get(setting, default)), target))
            actual = {
                (port.get("host_ip"), str(port["published"]), port["target"]) for port in ports
            }
            if actual != expected:
                raise ValueError(
                    f"Unexpected {name} listeners remain in a Compose override; remove the stale/broad mapping before startup."
                )
        elif any(port.get("host_ip") != "127.0.0.1" for port in ports):
            raise ValueError(
                f"{name} must remain loopback-only; correct its Compose override before startup."
            )


def atomic_write(path, content, backup=False):
    """Publish complete private bytes without losing the original rollback point.

    The caller serializes writers. Same-filesystem replacement is atomic;
    failures leave the old file usable. Save the first original once, never
    replace it with a later generation, and skip unchanged bytes so repeated
    startup does not churn local state.
    """
    data = content.encode()
    if path.exists() and path.read_bytes() == data:
        return
    if backup and path.exists():
        backup_path = path.with_name(path.name + ".before-lan")
        if not backup_path.exists():
            backup_path.write_bytes(path.read_bytes())
            backup_path.chmod(0o600)
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=".network-")
    try:
        with os.fdopen(descriptor, "wb") as output:
            output.write(data)
        os.replace(temporary, path)
    finally:
        if Path(temporary).exists():
            Path(temporary).unlink()


def configuration_inputs(root):
    """Resolve environment precedence before taking ownership of the file list.

    COMPOSE_FILE and its separator can originate only in the caller's shell,
    even on a fresh setup. Persist their separator with the generated list so
    a later shell uses the same preserved files.
    """
    env = root / ".env"
    content = env.read_bytes().decode()
    settings = read_settings(content)
    effective_settings = settings | {
        key: value
        for key, value in os.environ.items()
        if key in settings
        or key.startswith("LOCAL_LAN_")
        or key in {"COMPOSE_FILE", "COMPOSE_PATH_SEPARATOR"}
    }
    separator = effective_settings.get("COMPOSE_PATH_SEPARATOR", ":")
    files = [
        Path(file) if Path(file).is_absolute() else root / file
        for file in effective_settings.get("COMPOSE_FILE", "compose.yaml").split(separator)
    ]
    return env, content, effective_settings, separator, files


def preserve_overrides(env, files, state_dir, settings):
    """Replace recognized legacy/managed overlays and retain all unrelated inputs.

    Content-addressed copied overlays keep previous configurations available for
    rollback. Unknown user mounts are rejected by strip_legacy before .env changes.
    """
    stale, preserved = set(), []
    legacy = [file for file in files if file.name == ".env.lan-compose.yaml"]
    for file in files:
        if file in legacy:
            model, addresses = strip_legacy(compose_json(env, [file], raw=True), settings)
            stale |= addresses
            preserved.append(publish_overlay(state_dir, model))
        elif not is_managed_overlay(file, state_dir):
            preserved.append(file.resolve())
        else:
            old = compose_json(env, [file], raw=True)
            stale |= {
                port.get("host_ip")
                for port in old.get("services", {}).get("gateway", {}).get("ports", [])
                if usable(port.get("host_ip"))
            }
    return stale, preserved, bool(legacy)


def is_managed_overlay(file, directory):
    """Recognize immutable generated files without discarding user overrides.

    A filename prefix alone is not ownership evidence. User-created files and
    edited generations remain inputs; final binding validation rejects conflicting
    listeners instead of silently removing their other settings.
    """
    if file.parent != directory or not re.fullmatch(r"network-[0-9a-f]{16}\.json", file.name):
        return False
    return file.name == f"network-{hashlib.sha256(file.read_bytes()).hexdigest()[:16]}.json"


def prepare(root, candidates=None):
    """Validate and publish the local network contract under the caller's lock.

    Immutable overlay generations are written before the single atomic .env
    replacement. An interruption cannot leave .env referring to a partial file;
    its original bytes remain backed up for explicit rollback.
    """
    env, content, effective_settings, separator, files = configuration_inputs(root)
    effective = compose_json(env, files)
    state_dir = root / ".local"
    state_dir.mkdir(mode=0o700, exist_ok=True)
    stale, preserved, legacy = preserve_overrides(env, files, state_dir, effective_settings)
    enabled = effective_settings.get("LOCAL_LAN_ENABLED", "true" if legacy else "false").lower()
    if enabled not in {"true", "false"}:
        raise ValueError("LOCAL_LAN_ENABLED must be true or false.")
    address = (
        select_address(
            discover() if candidates is None else candidates,
            effective_settings.get("LOCAL_LAN_INTERFACE", ""),
            effective_settings.get("LOCAL_LAN_IP_OVERRIDE", ""),
        )
        if enabled == "true"
        else "127.0.0.1"
    )
    overlay, state = network_overlay(effective_settings, address, stale, effective)
    preserved.append(publish_overlay(state_dir, overlay, "network"))
    updates = {
        "LOCAL_LAN_ENABLED": enabled,
        "COMPOSE_FILE": separator.join(map(str, preserved)),
        "COMPOSE_PATH_SEPARATOR": separator,
        "GATEWAY_PUBLIC_URL": state["gateway"],
        "SERVERS_INVITATIONS_LANDING_URL": state["web"] + "/invite",
        "NOTIFICATIONS_RECOVERY_EMAIL_LINK_BASE_URL": state["web"] + "/password-recovery",
    }
    staged = state_dir / ".env.network-validation"
    atomic_write(staged, patch_settings(content, updates))
    assert_bindings(compose_json(staged, preserved), address, effective_settings)
    atomic_write(env, patch_settings(content, updates), backup=True)
    atomic_write(state_dir / "network-state.json", json.dumps(state, indent=2) + "\n")
    staged.unlink()
    return state


def publish_overlay(directory, model, prefix="preserved"):
    """Write an immutable overlay before .env can refer to its generation.

    Content addressing makes retries idempotent and keeps older configurations
    available for rollback. The environment replacement is the commit point;
    interrupted preparation can leave harmless unreferenced complete files.
    """
    content = json.dumps(model, indent=2) + "\n"
    path = directory / f"{prefix}-{hashlib.sha256(content.encode()).hexdigest()[:16]}.json"
    atomic_write(path, content)
    return path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    arguments = parser.parse_args()
    try:
        result = prepare(arguments.root.resolve())
        print(f"Local client address: {result['address']}")
    except (ValueError, OSError, subprocess.TimeoutExpired) as error:
        raise SystemExit(str(error)) from None
