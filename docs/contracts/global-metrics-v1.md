# Global platform metrics v1

Backoffice reads each owning service through existing protected Gateway prefixes.
Users owns activity and private embed signing, Servers owns creation history, and
Communications owns sent-message history. No service reads another service's database
and Gateway does not aggregate results. Datadog is an optional daily trend surface.
The system diagram remains in [System architecture](../system-architecture.md).

## Public reads

| Gateway route | Indicator |
| --- | --- |
| `GET /api/v1/users/admin/metrics` | Distinct active user IDs across the entire interval |
| `GET /api/v1/servers/admin/metrics` | Committed server creations, including retained suspended/deleted roots |
| `GET /api/v1/messages/admin/metrics` | Committed channel message sends, including subsequently deleted history |

All three accept ISO `start_date` and `end_date`, inclusive UTC dates. Omitted end
means today; omitted start means six dates before end. The interval may contain at
most 90 dates, must be ordered and cannot extend past UTC today. A current-day read
observes activity so far. Default is the last seven calendar dates, not 168 hours.

Each response contains `start_date`, `end_date`, `count` (nonnegative integer or
null), `as_of` (aware UTC timestamp), `coverage_started_at` (aware UTC timestamp or
null), and `complete` (boolean). Example for a tracked overlap:

```json
{
  "start_date": "2026-10-18",
  "end_date": "2026-10-24",
  "count": 12,
  "as_of": "2026-10-24T15:30:00Z",
  "coverage_started_at": "2026-10-24T15:00:00Z",
  "complete": false
}
```

Null coverage means the owner has complete existing history (Servers). A period
entirely before Users/Communications coverage has `count: null` and `complete: false`.
An overlapping period counts its tracked portion and remains explicitly incomplete.
A known empty portion returns zero; missing history never becomes zero. Backoffice
labels coverage and observation times independently for each owner. The three reads
are not one atomic cross-service snapshot.

Every owner rechecks canonical current staff identity after trusted Gateway ingress.
Anonymous/invalid sessions receive 401, authenticated non-staff receive 403, invalid
periods receive 422, and expected storage failures receive a generic 503. Successful
reads and explicit policy failures are non-cacheable. Gateway strips forged identity
headers and performs uncached Users session validation before each protected request.

## Measurement rules

Active means a successful sign-in (including registration's initial session, password,
PIN, Google and completed 2FA) or accepted Gateway current-session validation for an
HTTP request/WebSocket handshake. It is independent of downstream resource permission.
A continuing socket, delivered events, background refresh or idle connection alone
creates no daily activity. Loading channel history is an authenticated HTTP request.

Users unions existing sign-in session timestamps with unique `(UTC day, user_id)`
validation rows, then counts distinct IDs across the entire selected interval.
Later suspension, logout and multiple sessions do not remove past participation.
All five sign-in paths materialize their activity day in the existing auth transaction.
That durable projection survives the credential-retention purge; the session union
also reads overlapping sign-in facts while credential rows remain available.
Daily validation rows deliberately have no account-lifetime foreign key.

Communications increments an identifier-free daily counter in the same transaction
as a newly inserted message and outbox event. Transaction failure rolls all three
back. Client-message replays and broker redelivery do not increment it. Edits,
redactions and channel/server purges leave the aggregate unchanged. MongoDB's unique
UTC-day key handles multiple instances; first-insert races use existing bounded
transaction retry behavior. Notifications and realtime fan-out are not data sources.

Users and Communications migrations establish immutable coverage without historical
backfill. Old processes must be drained before migration so they cannot accept
untracked work after that cutover. The first UTC day is partial. Counts contain no
content; Datadog receives only global aggregate numbers and stable environment/service tags.

## Secure graph grant

`GET /api/v1/users/admin/metrics/datadog-embed` also authorizes staff when disabled.
It returns `{"enabled": false}` or `enabled: true`, a signed `url`, and aware
`expires_at`. The latter URL is single-use and valid for 30 minutes under Datadog's
contract. Users signs `nonce|timestamp` with HMAC-SHA256 using a server-only credential.
No provider call or privileged browser API is involved. Do not log, persist or cache
the signed URL. Backoffice holds it only while mounted and requests a fresh grant on
Reload graphs. Session loss removes the iframe; Datadog owns any already-established
provider session, so this is not a promise of instantaneous provider-side revocation.

Graph controls are independent from Backoffice's custom date filter. The embed's
preset controls cannot select arbitrary custom dates. Daily active-user gauges are
never summed to claim period-wide uniqueness. Configuration, source dashboard and
verification are in [Datadog setup](../observability/datadog.md).

In local development only, the optional `datadog-local` Compose profile substitutes
the fixed loopback emulator URL using the same grant response and signature format.
The owning backends reject its opt-in outside development; production Backoffice
builds reject local HTTP embeds. The emulator accepts the real daily gauges and
keeps only a disposable cache, without changing authoritative counts or migrations.
