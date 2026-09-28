# Web architecture

This workspace contains the browser interface. It shares TypeScript business
logic with the Mobile workspace through `@discordia/shared`. Each platform
retains its own UI and build output; the staff backoffice remains separate.

Platform presentation code should be grouped under `src/features/<feature>`. Route-level code
composes features; shared presentation components belong under
`src/components/ui`; concrete cross-cutting infrastructure belongs under
`src/core` or `src/lib` only when it has a consumer. Do not reserve empty folder
trees.

The web client communicates only with `discordia-gateway`. OpenAPI documents
will be evaluated as the source of generated API types after backend contracts
stabilize. The client must handle loading, network failure, timeout, and partial
response states explicitly.

Web voice uses authenticated Gateway `/ws` for admission and WebRTC signaling.
Media flows between client peers; Communications does not relay it. See the
[Web voice decision](../../../docs/adr/0011-web-voice-client.md).

Text conversations use the shared Gateway message adapter and a browser socket
constructor with the approved credential subprotocols. Channel readiness precedes
HTTP history, and the shared hook owns ordering, deduplication and reconnect
cursors. Tests supply fixtures explicitly. See [Web backend integration](backend-integration.md)
for authentication, transport and browser lifecycle rules.

## Shared implementation

Business types, validation, form state, mock adapters, Gateway transport and
session state live in `packages/shared` at the repository root. Platform feature
folders contain screens and presentation components. Route files compose those
screens and provide platform navigation. Read the root README for current demo
limitations and commands.
