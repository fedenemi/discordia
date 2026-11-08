# Private calls on Web and Android

Start **Llamar** in an existing direct conversation. A provisional contact must
exchange its first message to create that conversation. Incoming calls appear
above existing dialogs, including while another screen is open. Accept, reject,
cancel and hang-up controls belong to the signed-in workspace, not the DM screen.

```mermaid
sequenceDiagram
  participant View as Web / Android
  participant Shared as Login-owned call state
  participant Backend as Gateway / Communications
  participant Media as Platform WebRTC
  View->>Shared: Explicit start from existing DM
  Shared->>Backend: call.start.v1
  Backend-->>Shared: Ringing state / incoming notification
  View->>Shared: Explicit accept on one device
  Shared->>Backend: call.accept.v1
  Backend-->>Shared: Active state with selected endpoints
  Shared->>Media: Request microphone and create peer
  Media->>Backend: Caller offer / callee answer / ICE through existing socket
  Note over Media: Audio travels between client peers
  Media-->>View: Connected only when peer is connected
  View->>Shared: Hang up
  Shared->>Media: Stop tracks and close peer immediately
  Shared->>Backend: call.end.v1; disconnect is fallback
```

## Ownership and decisions

- Shared validates the existing [backend wire contract](../../discordia-communications/docs/private-calls.md),
  orders state by revision and serializes negotiation. One session-wide owner survives
  navigation and access-token renewal; changing login immediately closes old work.
- Gateway uses the existing browser credential subprotocols or native bearer header.
  No call credential, audio, SDP or ICE enters logs, storage or navigation URLs.
- The backend rings all recipient endpoints and selects the first acceptance.
  Other devices show **Llamada en otro dispositivo** and cannot control its audio.
  The backend enforces DM membership and the Users contact decision; the UI does
  not infer who blocked whom from neutral contact errors.
- A ring captures nothing. Start/accept explicitly replaces server audio in this
  tab/app; server join similarly ends its private call. Backend server-room occupancy
  remains independent. Other tabs/devices have their own local media.
- Capture starts only after active selection and local consent. The caller offers;
  the callee answers after queuing early ICE. The 30-second media connection budget
  also bounds a pending permission prompt. A late result is released after cancellation.
- **Llamada conectada** means the peer connected, not merely that acceptance or
  signal publication was acknowledged. Web retains visible audio recovery controls
  if browser autoplay is blocked. Android plays received audio natively.
- End, remote termination, socket loss and logout stop local media immediately.
  Reconnect creates a new endpoint and performs reads only. Expiry/disconnect may
  take time to settle backend occupancy; old negotiation is never resumed.
- Backend no-answer is 30 seconds, including offline recipients. Reject versus
  accept can return the winning active state; an ACK is not proof rejection won.
- Web navigation/hidden tabs retain calls; page departure closes them. Android
  navigation retains calls while the activity is visible. Native background/stop
  ends them; returning does not resume audio. Permission dialogs use the existing
  visibility module; old APKs retain conservative AppState cleanup.
  Returning before an incoming ring expires restores its answer controls without capture.

See the [short client ADR](adr/0025-private-call-clients.md) for alternatives.

## Verification

From the App root, run `npm run validate`, the maintained dependency audit and
Web runtime image build. Focused tests live under each platform's `privateCalls`
feature and `packages/shared/src/privateCalls`. They exercise runtime validation,
correlation, device races, early ICE, cancellation, transport loss and login cleanup.

Run the explicit contract probe against a compatible disposable stack:

```sh
PRIVATE_CALL_GATEWAY_BASE_URL=http://127.0.0.1:1354 \
  npm run test --workspace=@discordia/shared -- --config vitest.private-calls-gateway.config.ts
```

It registers two test accounts, creates their DM and checks Shared call ownership,
offer/answer delivery, independent DM-socket closure, rejection, remote hang-up
and offline no-answer through real Gateway/Users and Communications. It revokes
its sessions; use disposable databases because account/message rows remain.

Browser checks used the actual Shared owner, Web media driver, panel and playback
with synthetic audio. Both mock signaling and a real isolated Gateway/Users,
MongoDB/RabbitMQ and two Communications processes passed bidirectional RTP,
navigation, incoming over Profile, mute, and remote hang-up with closed peers
and zero capture. Compact 320px controls passed with mock signaling.
This verifies browser WebRTC and backend integration, not audible-device acceptance.

Still verify audible Web↔Web, Android↔Web and Android↔Android calls through a
compatible migrated Gateway stack and rebuilt Android APK, including denial, no-answer, reject,
cancel, hang-up from either side, multiple answering devices, logout/account change,
pending capture at teardown and background/return. Bundle exports do not prove
native calls. No push, terminated-app reception or system call UI is claimed.

Environment variable additions/changes: **None**. App migrations: **None**.
Dependencies/native permissions: **None added**. Existing public Gateway origins,
microphone permission, native WebRTC and visibility module are reused. Deploy only
against the compatible Communications private-call contract and its migration.
