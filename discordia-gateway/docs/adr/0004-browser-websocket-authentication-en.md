> English translation of [`0004-browser-websocket-authentication.md`](0004-browser-websocket-authentication.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0004: Authenticate browser WebSocket handshakes

- Status: Accepted
- Date: 2026-09-24
- Issue: DIS-199

## Context

Gateway already validates a Bearer access token and asks Users for current
session state during every `/ws` handshake. The standard browser `WebSocket`
constructor cannot set `Authorization`, so Web cannot use that existing path.
The constructor can offer subprotocols. When it does, the browser requires the
server to select one of the offered values in its `101` response.

## Decision

Web passes exactly two ordered protocol values to `new WebSocket(gatewayUrl, ...)`:

1. `discordia.auth.v1`, a public, fixed protocol name.
2. `discordia.jwt.<access-token>`, where the token is the existing Users access
   JWT, not a refresh token or a new long-lived credential.

The values travel in `Sec-WebSocket-Protocol` on `GET /ws`, never in the URL.
Gateway rejects a malformed list or a request that also supplies `Authorization`.
It applies the same JWT signature, claims, and Users current-session checks as
the existing Bearer path. Before proxying, it removes all client subprotocol and
identity headers. Communications receives only Gateway-confirmed identity.
Only a successfully proxied `101` response selects `discordia.auth.v1`; the
credential-bearing value is never returned or forwarded.

Native clients can keep using the existing Bearer handshake without requesting
these protocols. Domain access remains Communications' responsibility. A Web
client refreshes its short-lived access token through the existing HTTP session
flow before a new connection; Gateway does not revalidate an already-open socket.

## Alternatives considered

- A token in the URL leaks to common request logs and violates the client
  contract.
- Ambient refresh cookies would turn the handshake into a cross-origin request
  with CSRF and origin-policy questions; refresh credentials also belong only
  to Users.
- A one-use ticket requires a new issuance route and shared ticket store even
  though the current access JWT already proves possession and expires quickly.
- Echoing the credential-bearing protocol would place the JWT in the response
  and expose it to additional header logging. The fixed offered value satisfies
  browser negotiation without doing so.

## Consequences and verification

The JWT appears in a request header at Gateway, so upstream proxies and
observability tooling must not record `Sec-WebSocket-Protocol`. Gateway itself
never logs it. TLS is required outside loopback development. A browser gets
only an error/close event on a rejected handshake; it cannot read the 401/503
body, so it checks session state through HTTP before retrying or logging out.

Unit tests cover accepted, malformed, and ambiguous handshakes, header
stripping, and constant protocol negotiation. The isolated integration test
checks browser-formatted handshakes through Gateway to Communications, including
revoked/expired sessions and forged identity headers. A browser smoke check
must also confirm that the `WebSocket` constructor accepts the selected protocol.
