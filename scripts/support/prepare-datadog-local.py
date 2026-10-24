"""Generate or reuse a private local-only credential without touching real keys.

The caller captures stdout into its environment; never print this output to a log.
The ignored cache file is reused across starts and is never part of browser builds.
"""

import os
import re
import secrets
import sys
from pathlib import Path


def prepare(path):
    """Preserve a private generated key; reject unsafe modes or edited contents."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not path.exists():
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "w") as output:
            output.write(secrets.token_hex(32))
    if path.stat().st_mode & 0o077:
        raise SystemExit(
            "Local Datadog credential must be accessible only to its owner"
        )
    credential = path.read_text()
    if not re.fullmatch(r"[0-9a-f]{64}", credential):
        raise SystemExit(
            "Invalid local Datadog credential; preserve or replace the local file"
        )
    return credential


if __name__ == "__main__":
    print(prepare(Path(sys.argv[1])))
