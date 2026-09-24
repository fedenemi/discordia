# Mobile backend integration

This guide records the agreed frontend boundary for the Android and iOS client.
It is a working reference, not an API specification: routes, payloads,
authentication, and realtime events are implemented only after their owning
backend service publishes an approved, versioned contract.

## Current readiness

Discordia has persistence models, migrations, health checks, local Compose
wiring, gateway routing infrastructure, and approved Users session and recovery
contracts. Mobile registration, login, refresh, restoration, logout, recovery
request, and password reset now use those contracts through the Gateway. Mobile
server creation, navigation, and the
paginated membership list use the versioned Servers contracts through the Gateway;
server icon upload is still pending. Mobile channel creation uses the merged
DIS-121 contract with shared validation and the production Gateway transport.
That transport and the native screen were verified on physical Android against
the local integrated stack. The authenticated own-profile route now reads and
updates the approved Users profile contract through Gateway.
Mobile invitation management uses the merged DIS-124 contract for creation,
metadata listing, and revocation. It shares the Web state and transport rules but
owns native presentation and sharing. The channel transport and screen were
verified on physical Android; the invitation screen currently has component and
bundle evidence but still needs an on-device integrated check. Recovery links enter
through `discordia://reset-password#reset_id=...&token=...`; Mobile copies the proof
to memory and replaces the route without the fragment before calling Gateway. Reset
success returns to login and does not create a session. A physical-device check still
requires the delivery environment to emit the native scheme instead of the Web entry
URL. Other product HTTP
endpoints, public OpenAPI documents, and an authenticated realtime protocol are
still pending.

Mobile channel deletion uses the approved Servers DELETE through the Gateway. A
native confirmation collects the exact channel name; an accepted response removes
the channel from navigation while downstream history and read-state cleanup runs.
Component and bundle checks do not establish physical Android integration evidence.

The Mobile text-channel conversation reuses the shared message contract behind
an injectable fixture. Production realtime delivery remains pending.

Communications defines authenticated `/ws` commands and events for channel
subscription, message persistence, acknowledgements and delivery. Gateway also
routes `/ws`; DIS-134 multi-instance wiring and DIS-150 Servers access decisions
are complete. The approved native credential handshake is the remaining
production blocker. DIS-136 therefore keeps the Mobile conversation behind an
injectable fixture; do not infer transport behavior from database models or
direct-service documentation.

Mobile unread indicators consume
`GET /api/v1/notifications/servers/{server_id}/unread` through Gateway. The
shared reader supplies an aggregate server flag and visible unread text-channel
IDs; Notifications remains authoritative. Mobile refreshes the snapshot when
server navigation regains focus, retains navigation during partial failures,
and exposes an independent retry. Component and bundle evidence is available;
live integrated and physical Android acceptance remain pending.

## Backend boundary

| Concern                                                 | Owner          | Mobile client responsibility                                                          |
| ------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------- |
| Public entry point                                      | Gateway        | Call the gateway only. Never call a service or database directly.                     |
| Identity, sessions, recovery, profile                   | Users          | Render contract results; Users remains authoritative.                                 |
| Servers, channels, roles, memberships, permissions      | Servers        | Hide unavailable actions when useful, but never treat a UI check as authorization.    |
| Message history, presence, realtime and voice signaling | Communications | Connect only through its approved gateway contract.                                   |
| Notification state, preferences and delivery            | Notifications  | Register or present device state only after its contract exists.                      |
| Audio, video and screen media                           | Client peers   | Use WebRTC once signaling is approved; media never travels through a backend service. |

Backend implementation languages are not frontend dependencies. Users, Servers,
and Communications use Python/FastAPI; Notifications uses Kotlin/Spring; Kong
provides gateway routing. Mobile integrates with documented HTTP/WebSocket
contracts and generated or maintained TypeScript clients, never by importing
service code.

## Transport decision

| Need                                                                    | Intended transport                                            | Current state                                   |
| ----------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------- |
| Register, sign in and manage the current session                        | Versioned HTTP through the gateway                            | Integrated with the approved Users contracts    |
| Recover access and replace a forgotten password                         | Versioned HTTP through the gateway                            | Integrated; physical deep-link check pending    |
| Create and open a server                                                | Versioned HTTP through the gateway                            | Integrated; live E2E verification pending       |
| Create text and voice channel metadata                                  | Versioned HTTP through the gateway                            | Integrated and accepted on physical Android     |
| Read the current user's profile                                         | Versioned HTTP through the gateway                            | Integrated; physical Android acceptance pending |
| Save the current user's profile                                         | Versioned multipart HTTP through the gateway                  | Integrated; physical Android acceptance pending |
| Create, list, share, and revoke server invitations                      | Versioned HTTP through the gateway                            | Integrated; physical Android check pending      |
| Confirm and initiate channel deletion                                   | Versioned HTTP through the gateway                            | Integrated; physical Android check pending      |
| Change a role                                                           | Versioned HTTP through the gateway                            | Contract pending                                |
| Load server and channel unread indicators                               | Versioned HTTP through the gateway                            | Mobile integrated; physical check pending       |
| Deliver a live message, presence change, room change, or call signaling | Authenticated WebSocket through the gateway to Communications | Client handshake/signaling pending              |
| Send audio, video, or screen frames                                     | Peer-to-peer WebRTC                                           | Signaling and STUN/TURN decisions pending       |
| Notify a user away from the app                                         | Notification provider owned by Notifications                  | Push registration and delivery contract pending |

Do not add polling to imitate chat or presence. A fixture can demonstrate a
state during UI work, but it must not become a second production protocol.

## Mock-first workflow

1. Choose one mandatory story and its acceptance criteria from `Enunciado.md`.
2. Build the route, accessible UI, and loading, empty, error, retry, and
   partial-content states using feature-local fixtures.
3. Keep the fixture behind a feature adapter or hook. Screens must not know
   whether data is mock or remote.
4. Record the required backend dependency: owner, gateway capability, expected
   data, authorization outcome, errors, and acceptance evidence. Mark unknowns
   as pending rather than guessing them.
5. Replace the fixture adapter only after the owning service publishes the
   approved contract. Preserve the screen-facing interface where possible.
6. Verify the real gateway flow for success, validation errors, unauthenticated
   or forbidden access, timeout, empty data, duplicate submission, and
   reconnect behavior when applicable.

For realtime stories, prove cross-client behavior: a Web action must appear in
Mobile and a Mobile action must appear in Web.

## Channel-message UI

DIS-136 adds an accessible Mobile text-channel route and composer using the
shared `ChannelMessagesAdapter`. It exposes connecting, connected, disconnected
and error states; validates empty, null-byte and over-2000-character content;
blocks duplicate submission; preserves failed drafts; and renders one persisted
message when acknowledgement and broadcast both arrive.

This is not live messaging evidence. DIS-134 and DIS-150 are complete; the
default adapter remains an isolated fixture until the native credential
handshake is approved. DIS-139 presents paginated history and sequence-based
catch-up through the shared adapter without claiming a backend cursor format.
Android/iOS exports prove bundling only; physical-device acceptance must be
recorded separately.

## Unified frontend branch

The integrated UI preserves profile reading/editing, password recovery, paginated
server navigation, channel creation/deletion, invitation management, and unread
snapshots alongside fixture-based chat/history. Presentation changes do not
replace Gateway adapters or introduce new backend contracts. Message history
and sending remain fixture-only; an export or browser preview is not live
transport or physical-device evidence.

## Contract checklist

Before an HTTP integration starts, agree on:

- gateway path, HTTP method, version, and owning service;
- request/response schemas, field names, identifiers, timestamps, ordering, and
  pagination where needed;
- client-visible validation limits, including characters, bytes, attachment
  types, and sizes where the story accepts those inputs;
- session and authorization outcomes;
- safe error shape, status codes, timeout, retry, and idempotency behavior;
- OpenAPI location plus ownership of the generated or maintained client;
- reachable test data or integration environment.

Before implementing a mobile WebSocket client, additionally agree on:

- gateway `wss` route and an authentication method that does not expose tokens
  in long-lived URLs or logs;
- versioned command, event, acknowledgement, and error envelopes;
- request/message identifiers, deduplication, ordering, replay cursor,
  reconnect backoff, heartbeat, and terminal failure behavior;
- channel admission/revocation and WebRTC offer, answer, ICE, mute, and leave
  signaling;
- observability-safe logging: never log tokens, message bodies, or signaling
  payloads.

## Mobile-specific rules

`EXPO_PUBLIC_API_BASE_URL` is the public gateway address embedded in the client
build. A physical device cannot reach the development machine through its own
`127.0.0.1`; use the machine's LAN address and suitable firewall/network
configuration for local testing. Production must use the approved public
HTTPS/WSS gateway address. `EXPO_PUBLIC_*` values are public build inputs and
must never contain credentials, privileged tokens, or private keys.

Treat foreground, background, and reconnect transitions as explicit UI states.
Request microphone, camera, and notification permissions only when their feature
is initiated, explain denial, and retain a usable fallback state. Deep links and
session storage remain client responsibilities, but their data format and token
lifecycle must follow the future authentication contract rather than being
invented by the app.

The Mobile refresh token is returned in the response body and persisted only in
the native secure store. The access token remains in memory. App startup restores
the presentation identity only after a successful Gateway refresh; expiry renews
the access token one minute early, and logout revokes the server session before
clearing local state. Successful registration enters that same lifecycle instead
of creating a separate client-side session path.

Profile editing requests photo-library permission only when image selection is
initiated. The selected local asset is converted to the shared avatar upload
model and sent with supplied text fields as multipart data. A successful response
updates both the visible profile and the presentation identity stored with the
native refresh session; storage failure never rewrites a successful server result
as a failed save.
