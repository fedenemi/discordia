> English translation of [`0003-local-users-signing-key-handoff.md`](0003-local-users-signing-key-handoff.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0003: Hand off the local Users signing key without weakening it

- Status: Accepted
- Date: 2026-09-14
- Issues: DIS-146, discovered while verifying DIS-99

## Context

The Users image correctly runs as the non-root `app` user (UID/GID 999), and the
local RSA private key is correctly generated as mode `0600`. Docker Compose local
file-backed secrets are implemented as bind mounts. This Compose implementation
explicitly ignores secret `uid`, `gid`, and `mode`, presenting the file as root-owned
inside the container. Users therefore cannot read the key and fails closed during
startup even though both isolated properties are secure.

Changing the host key to `0644` would make the application start but unnecessarily
expose its signing capability to every local host user. Running Users as root would
discard the image's least-privilege boundary.

## Decision

For the local Compose environment only, start the Users container through
`scripts/support/run-users-with-private-key.sh` as root. The wrapper:

1. copies the read-only Compose secret to `/run/discordia/users-auth-private-key.pem`;
2. assigns it to `app:app` with mode `0400`;
3. sets `HOME`, `USER`, and `LOGNAME` to the normal app-user values; and
4. replaces itself with Uvicorn through `setpriv` as `app` UID/GID 999 with only
   that user's supplementary groups.

The service command is explicit in Compose so the wrapper always has a program
to execute. Gateway separately mounts only the public key.

## Alternatives rejected

- **Compose long secret syntax:** tested and rejected because local file sources
  emit a warning that ownership/mode fields are ignored.
- **Make the host private key world-readable:** simple but weakens the key at rest.
- **Run the API as root:** grants permanent privilege for a one-time file operation.
- **Change the production image around a local Compose limitation:** expands the
  runtime contract beyond this development-only infrastructure problem.
- **Persist a copied key in a named volume:** unnecessarily creates another durable
  copy and cleanup/rotation responsibility.

## Consequences

- Container configuration temporarily starts as root, so the wrapper is a
  security-sensitive, read-only mounted file and its behavior is contract-tested.
- The long-running Users process and private runtime key are verified as UID/GID
  999 and mode `0400` in the session integration path.
- Setting the app-user environment matters: leaving `HOME=/root` caused asyncpg's
  optional client-key probe to fail with `PermissionError`, which readiness exposed
  as 503 during implementation.
- Production secret delivery remains a deployment-specific decision and must not
  copy this local workaround without re-evaluating the platform's native secret
  ownership support.
