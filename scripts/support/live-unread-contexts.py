#!/usr/bin/env python3
"""Resolve and pin the real source repositories used by the unread assertion.

The shell launcher must never build whichever sibling checkout happens to be
nearby when that checkout lacks a prerequisite feature. This helper verifies
repository identity, optional manifest SHAs, the unread contract, and the
service/client symbols that identify the required runtime revisions. It emits
only repository paths and SHAs; malformed manifests and Git failures become
fixed codes without reflecting file contents or command output.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

REPOSITORIES = (
    "discordia-infra",
    "discordia-notifications",
    "discordia-communications",
    "discordia-app",
    "discordia-gateway",
    "discordia-users",
    "discordia-servers",
)

SYMBOLS = (
    ("discordia-infra", "discordia.notifications.unread", "docs/contracts/unread-notifications-v1.md"),
    ("discordia-infra", "notifications.unread.changed.v1", "docs/contracts/unread-notifications-v1.md"),
    ("discordia-infra", "notifications.unread.checkpoint.v1", "docs/contracts/unread-notifications-v1.md"),
    ("discordia-notifications", "UNREAD_LIVE_ENABLED", "src/main/resources/application.yaml"),
    ("discordia-notifications", "UnreadPublicationWorker", None),
    ("discordia-communications", "RabbitMQUnreadConsumer", None),
    ("discordia-communications", "discordia.notifications.unread", None),
    ("discordia-app", "NotificationSessionProvider", None),
    ("discordia-app", "MobileUnreadLifecycle", None),
    ("discordia-gateway", "communications-websocket", "config/kong.yaml"),
    ("discordia-gateway", "notifications-api", "config/kong.yaml"),
    ("discordia-users", "session-validations", "app/modules/identity/sessions/router.py"),
    ("discordia-servers", "channel-access-decisions", "app/modules/community/internal_router.py"),
)


class ContextError(Exception):
    """Identify a safe source-context failure without carrying sensitive text."""


def git(context: Path, *arguments: str) -> str:
    """Read one Git identity value while keeping stderr out of assertion output."""
    try:
        return subprocess.run(
            ["git", "-C", str(context), *arguments],
            check=True,
            text=True,
            capture_output=True,
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError) as error:
        raise ContextError("source_not_git") from error


def has_symbol(contexts: dict[str, Path], repository: str, symbol: str, path: str | None) -> bool:
    """Check a tracked contract/source symbol without printing matching lines."""
    command = ["git", "-C", str(contexts[repository]), "grep", "-q", "-F", symbol]
    if path:
        command.extend(("--", path))
    try:
        return subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    except OSError as error:
        raise ContextError("source_check_failed") from error


def sibling_root(infra: Path) -> Path:
    """Find the normal workspace layout only when all six sibling checkouts exist."""
    candidate = infra.parent
    while candidate != candidate.parent:
        if all((candidate / name / ".git").exists() for name in REPOSITORIES[1:]):
            return candidate
        candidate = candidate.parent
    raise ContextError("sibling_layout_missing")


def read_manifest(path: Path | None) -> dict[str, dict[str, str]] | None:
    """Accept only the seven path/SHA pairs; credentials and extra fields have no place here."""
    if path is None:
        return None
    try:
        document = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ContextError("manifest_invalid") from error
    if (
        not isinstance(document, dict)
        or set(document) != {"version", "repositories"}
        or type(document["version"]) is not int
        or document["version"] != 1
        or not isinstance(document["repositories"], dict)
        or set(document["repositories"]) != set(REPOSITORIES)
    ):
        raise ContextError("manifest_schema")
    return document["repositories"]


def repository_entry(
    name: str,
    infra: Path,
    workspace: Path | None,
    entries: dict[str, dict[str, str]] | None,
) -> tuple[Path, str | None]:
    """Resolve one context and enforce that a manifest pins the calling Infra worktree."""
    if entries is None:
        if name == "discordia-infra":
            return infra, None
        if workspace is None:
            raise ContextError("sibling_layout_missing")
        context, expected = workspace / name, None
    else:
        entry = entries[name]
        if not isinstance(entry, dict) or set(entry) != {"context", "sha"}:
            raise ContextError("manifest_entry")
        context, expected = Path(entry["context"]), entry["sha"]
        if not context.is_absolute():
            raise ContextError("manifest_context")
    try:
        context = context.resolve(strict=True)
    except OSError as error:
        raise ContextError("source_missing") from error
    if name == "discordia-infra" and context != infra:
        raise ContextError("infra_context_mismatch")
    if context.name != name:
        raise ContextError("source_identity")
    if expected is not None and (
        not isinstance(expected, str)
        or not re.fullmatch(r"(?:[0-9a-f]{40}|[0-9a-f]{64})", expected)
    ):
        raise ContextError("manifest_sha")
    return context, expected


def verified_row(name: str, context: Path, expected: str | None) -> dict[str, str]:
    """Return a source ledger row only when Git identity and expected revision agree."""
    top = Path(git(context, "rev-parse", "--show-toplevel")).resolve()
    actual = git(context, "rev-parse", "HEAD")
    if top != context:
        raise ContextError("source_identity")
    if expected is not None and actual != expected:
        raise ContextError("source_revision_mismatch")
    return {"repository": name, "context": str(context), "sha": actual}


def verify_contract(contexts: dict[str, Path]) -> None:
    """Require the real producer, consumer, gateway, identity, and client code paths."""
    for repository, symbol, path in SYMBOLS:
        if not has_symbol(contexts, repository, symbol, path):
            raise ContextError("source_contract_missing")
    migration_names = git(contexts["discordia-notifications"], "ls-files").splitlines()
    if not any(Path(path).name == "V2__unread_publication_outbox.sql" for path in migration_names):
        raise ContextError("source_contract_missing")


def source_map(infra: Path, manifest_path: Path | None) -> list[dict[str, str]]:
    """Verify pinned contexts before the launcher resolves any image build path."""
    entries = read_manifest(manifest_path)
    workspace = sibling_root(infra) if entries is None else None
    contexts: dict[str, Path] = {}
    rows = []
    for name in REPOSITORIES:
        context, expected = repository_entry(name, infra, workspace, entries)
        contexts[name] = context
        rows.append(verified_row(name, context, expected))
    verify_contract(contexts)
    return rows


def main(arguments: list[str]) -> int:
    """Return one sanitized, machine-readable source ledger for the shell launcher."""
    if len(arguments) not in (1, 2):
        print("manifest_arguments", file=sys.stderr)
        return 2
    try:
        infra = Path(arguments[0]).resolve(strict=True)
        manifest = Path(arguments[1]).resolve(strict=True) if len(arguments) == 2 else None
        repositories = source_map(infra, manifest)
    except (OSError, ContextError, TypeError, KeyError, subprocess.CalledProcessError) as error:
        code = error.args[0] if isinstance(error, ContextError) else "source_check_failed"
        print(code, file=sys.stderr)
        return 2
    print(json.dumps({"version": 1, "repositories": repositories}, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
