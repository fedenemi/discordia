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

WebRTC media flows between browser and mobile peers. Communications provides
authenticated WebSocket signaling but does not relay media.

The current backend foundation does not yet expose product HTTP contracts or an
authenticated realtime protocol. Build navigable UI against feature-local
fixtures first, then replace those adapters only when a gateway contract is
approved. See [Web backend integration](backend-integration.md) for transport,
contract, mock, and browser-lifecycle rules.

## Shared implementation

Business types, validation, form state, mock adapters, Gateway transport and
session state live in `packages/shared` at the repository root. Platform feature
folders contain screens and presentation components. Route files compose those
screens and provide platform navigation. Read the root README for current demo
limitations and commands.
