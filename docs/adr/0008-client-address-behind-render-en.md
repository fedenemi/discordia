> English translation of [`0008-client-address-behind-render.md`](0008-client-address-behind-render.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0008: Client address behind Render's proxies

- Status: Accepted
- Date: 2026-12-03

## Context

Every rate limit in `config/kong.yaml` uses `limit_by: ip`. Kong takes that address
from the TCP peer unless told otherwise. On Render the peer is never the client:

- The production gateway access log shows `127.0.0.1` as the client of every public
  request (observed 2026-12-03). Render forwards traffic through a proxy inside the
  instance.
- Render's health checks arrive directly from a `10.x` private address.
- Users, reached through the same Render path, resolves the last
  `X-Forwarded-For` entry of a public request to a `10.x` address, so Render's
  private proxies add themselves to the right of that header.

All clients therefore shared one bucket per route. The login limit of 10 per minute
applied to the whole platform, not to one client, and the general limit of 120 per
minute per service was shared by every signed-in user. One client could exhaust
either for everyone, and no client was individually limited.

## Decision

When the container runs on Render (`RENDER=true`, which Render sets itself), the
entrypoint exports three Kong settings unless the deployment already defines them:

| Setting | Default on Render | Effect |
| --- | --- | --- |
| `KONG_TRUSTED_IPS` | `127.0.0.1,10.0.0.0/8` | Only Render's own hops may report a client address |
| `KONG_REAL_IP_HEADER` | `X-Forwarded-For` | Where those hops report it |
| `KONG_REAL_IP_RECURSIVE` | `on` | Walk the header from the right and stop at the first untrusted address |

Reading from the right is what makes this safe. Each proxy appends the address it
received the request from, so the entries Render added are the rightmost ones. A
client can put anything it likes at the left of the header; Kong stops before
reaching it.

Outside Render nothing is set. Local Compose clients connect to Kong directly, so
the header is not trusted there and cannot be used to pick a bucket.

## Alternatives

- **Trust every address (`0.0.0.0/0`).** With a recursive walk Kong would then take
  the leftmost entry, which the client controls. Anyone could get a fresh bucket per
  request by changing a header.
- **Use a CDN header such as `CF-Connecting-IP`.** A single value is simpler to
  read, but Render does not document which such headers reach a service, and it
  could not be observed without deploying a header-logging build.
- **Limit by a header or credential instead of the address.** Public routes (login,
  registration, recovery) have no trusted identity before the request is processed.
- **Leave it and rely on Users' per-account limits.** Those bound guesses against
  one account; they do not bound one client, and the shared general limit would
  still be a platform-wide ceiling.

## Consequences

- Kong forwards `X-Forwarded-*` headers from trusted hops to the backends instead of
  replacing them. Backends must keep treating them as informational.
- What precedes Render's `10.x` entry in production was not observed. If Render's
  edge also appends a public edge address, Kong will resolve that address instead of
  the client. That is still no worse than the single shared bucket, and is corrected
  by adding the edge ranges to `KONG_TRUSTED_IPS`.
- After each deployment that changes these settings, read one public request in the
  gateway access log. Its first field must be the caller's public address, not
  `127.0.0.1`, a `10.x` address or a CDN edge address.
- The defaults describe Render. Another platform needs its own values.

## Verification

`tests/assert-client-ip-contract.sh` starts the image in Render mode and in local
mode without any backend. It checks that two clients behind the same private proxy
get separate buckets, that a forged leading `X-Forwarded-For` entry stays in the real
client's bucket, and that the local gateway ignores the header.
