# Push notifications v1

Notifications owns OS push delivery for Web and Android. It sends a content-free notice for a
channel mention, a direct message or a ringing private call to the recipient's registered devices
through Firebase Cloud Messaging (FCM) HTTP v1. Communications owns the committed message and call
facts; Users owns sessions;
App owns device registration, the OS permission prompt and foreground suppression. Gateway keeps
its existing `/api/v1/notifications` prefix route and identity headers; it adds no route or policy.

```mermaid
sequenceDiagram
    participant A as Web / Android
    participant G as Gateway
    participant C as Communications
    participant R as RabbitMQ
    participant N as Notifications
    participant F as FCM
    A->>G: PUT push device (token)
    G->>N: X-Discordia-User-Id + X-Discordia-Session-Id
    N->>N: Bind installation to user and session
    C->>R: mention / direct-message created (outbox)
    R->>N: Durable queue
    N->>N: Policy + device fan-out in the intake transaction
    N->>N: Worker re-checks policy before each send
    N->>F: Content-free message per device
    F-->>A: OS notification only while the app is not in the foreground
```

## Outcome and policy

Push is attempted only for:

| Trigger | Source event | Eligible when |
| --- | --- | --- |
| Channel mention | existing `communications.message_mentions_created.v1` | The source membership is still active, neither its server nor channel is hard-muted (DIS-76), the effective mode (channel override, then server override, then `all`) is not `none` (DIS-77), and the account push switch is on |
| Direct message | new `communications.direct_message_created.v1` | The recipient's account push switch is on |
| Private call ringing | `communications.private_call_ringing.v1` | The callee's account push switch is on and `ring_deadline` has not passed |
| Private call ring ended | `communications.private_call_ring_ended.v1` | The callee's account push switch is on |

All also require a device currently registered to the recipient and an event no older than
**10 minutes**; a ringing notice is additionally never sent after its `ring_deadline`. Ordinary channel activity never produces push. Notifications evaluates the policy
when it records delivery work and again immediately before every FCM request, so a mute, mode
change, departure, deletion, switch-off or unregistration takes effect for pending work. A client
cache or the foreground comparison is never delivery authorization.

The server does not know whether an app is open. Every client suppresses the OS notification while
it is in the foreground and keeps the existing in-app unread/mention indicators. Push never marks
anything read and never changes unread, mention, mute, mode or history state. Disabling push leaves
all in-app indicators intact.

## HTTP

All routes take identity only from the Gateway-trusted `X-Discordia-User-Id` header; device
registration also requires `X-Discordia-Session-Id`. Missing or noncanonical identity is `401`. Request bodies are strict JSON objects (no coercion,
unknown fields ignored as elsewhere). Malformed input is `400`. Responses send `Cache-Control:
no-store`. The routes exist only while `PUSH_NOTIFICATIONS_ENABLED=true`; clients treat `404` as
"push unavailable" and hide the controls.

| Method and path | Body | Success |
| --- | --- | --- |
| `GET /api/v1/notifications/push/settings` | — | `200 {"push_enabled":true}` |
| `PUT /api/v1/notifications/push/settings` | `{"push_enabled":false}` | `200 {"push_enabled":false}` |
| `PUT /api/v1/notifications/push/devices/{installation_id}` | `{"platform":"android","token":"<FCM registration token>"}` | `204` |
| `DELETE /api/v1/notifications/push/devices/{installation_id}` | — | `204` (idempotent) |

- `push_enabled` is account-wide and defaults to `true`. Turning it off deletes the account's
  pending deliveries in the same transaction; no device of that account receives push until it is
  turned on again. Only new events after re-enabling can produce push.
- `installation_id` is a canonical UUID the client generates once per app installation or browser
  profile and keeps locally. `platform` is `android` or `web`. `token` is 1–4,096 visible ASCII
  characters without whitespace.
- Registration binds the installation and token to the caller's user **and session**. If either the
  installation or the token was bound to another user, that old binding and its pending deliveries
  are deleted first, so a shared device never receives the previous account's notices. Repeating the
  same registration refreshes it. Each user keeps at most 10 devices; the least recently registered
  device beyond that is removed.
- `DELETE` removes the installation only when it belongs to the caller; otherwise it is a quiet
  `204`. Clients call it before logout. Notifications also consumes the existing
  `users.session_revoked.v1` event on `discordia.notifications.session-revocations.v1` and removes
  every device bound to the revoked session, covering logout from another device and staff
  suspension. Session expiry without a revocation event is not observed.

## Direct-message event

Communications inserts this outbox row in the same MongoDB transaction that commits a **new** direct
message; replays of an existing attempt add nothing. It carries no text, digest or client attempt ID.
The outbox publishes with confirms and mandatory routing using the type as the routing key on
`discordia.events`. Notifications consumes it on `discordia.notifications.direct-messages.v1` with the
standard dead-letter queue. Canonical example (`dis-78/direct-message-created.json` in both repos):

```json
{
  "id": "78000000-0000-4000-8000-000000000001",
  "type": "communications.direct_message_created.v1",
  "occurred_at": "2026-11-11T12:00:00Z",
  "payload": {
    "conversation_id": "78000000-0000-4000-8000-000000000002",
    "message_id": "78000000-0000-4000-8000-000000000003",
    "author_id": "78000000-0000-4000-8000-000000000004",
    "recipient_id": "78000000-0000-4000-8000-000000000005",
    "sequence": "1",
    "created_at": "2026-11-11T12:00:00Z"
  }
}
```

UUIDs are canonical lowercase strings, `sequence` is a positive signed-64-bit decimal string and
times are UTC `Z` ISO-8601. Author and recipient differ. Malformed payloads are dead-lettered.

## Private-call ringing events

A private call rings only on the callee's open sockets (see the Communications
[private-call contract](../../../discordia-communications/docs/private-calls.md)). These two events
let Notifications ring devices whose app is hidden or closed. They carry identifiers and times only.

```mermaid
sequenceDiagram
    participant C as Communications
    participant R as RabbitMQ
    participant N as Notifications
    participant F as FCM
    participant D as Callee device
    C->>C: Call write + outbox row in one MongoDB transaction
    C->>R: communications.private_call_ringing.v1
    R->>N: discordia.notifications.private-calls.v1
    N->>F: "Llamada entrante", tag = call_id, TTL 30 s
    F-->>D: Rings while the app is not in the foreground
    C->>R: communications.private_call_ring_ended.v1
    R->>N: Same queue
    N->>F: Replacing notice with the same tag
    F-->>D: Ring notice replaced (Android) or closed (Web)
```

Communications inserts the outbox row in the same MongoDB transaction as the call write:

- `communications.private_call_ringing.v1` when `call.start.v1` creates a **new** call. A retried
  start that recovers the retained call adds nothing. The call exists only after DM membership and
  the Users contact decision allowed it, so a blocked caller never produces the event.
- `communications.private_call_ring_ended.v1` on every transition out of `ringing`: `answered` when
  an endpoint accepted, otherwise the call's end reason (`rejected`, `cancelled`, `no_answer`,
  `disconnected`, `transport_unavailable`). Ending an already active call emits nothing.

Both use the same publication rules as the direct-message event (confirms, mandatory routing, type
as routing key on `discordia.events`, durable retry). Notifications binds both routing keys to the
single queue `discordia.notifications.private-calls.v1` with the standard dead-letter queue, so the
two events of one call normally arrive in order. Canonical examples (`dis-396/` in both repos):

```json
{
  "id": "39600000-0000-4000-8000-000000000001",
  "type": "communications.private_call_ringing.v1",
  "occurred_at": "2026-11-19T12:00:00Z",
  "payload": {
    "call_id": "39600000-0000-4000-8000-000000000002",
    "conversation_id": "39600000-0000-4000-8000-000000000003",
    "caller_id": "39600000-0000-4000-8000-000000000004",
    "callee_id": "39600000-0000-4000-8000-000000000005",
    "started_at": "2026-11-19T12:00:00Z",
    "ring_deadline": "2026-11-19T12:00:30Z"
  }
}
```

```json
{
  "id": "39600000-0000-4000-8000-000000000006",
  "type": "communications.private_call_ring_ended.v1",
  "occurred_at": "2026-11-19T12:00:12Z",
  "payload": {
    "call_id": "39600000-0000-4000-8000-000000000002",
    "conversation_id": "39600000-0000-4000-8000-000000000003",
    "caller_id": "39600000-0000-4000-8000-000000000004",
    "callee_id": "39600000-0000-4000-8000-000000000005",
    "outcome": "answered",
    "ended_at": "2026-11-19T12:00:12Z"
  }
}
```

Caller and callee differ and `ring_deadline` is after `started_at`. Notifications keeps one pending
delivery per device and call, keyed by (`installation_id`, `call_id`):

- Ringing creates the delivery unless one already exists for that call (duplicate, or an ended
  delivery that arrived first). It is discarded, not sent, once `ring_deadline` has passed.
- Ring ended **replaces** the delivery for every device the callee has registered at that moment,
  which also cancels a ring that was never sent. Redelivery of the same ended event is idempotent.
- Known limit: if a ringing event is published only after its ended notice was already delivered
  and removed, one stale ring notice can appear. It stops with its sound and opens the conversation.

Delivery is best effort: FCM acceptance does not prove that a device rang, and a device that never
received the ring still receives the quiet ended notice.

## FCM messages

Notifications sends one HTTP v1 request per device to
`https://fcm.googleapis.com/v1/projects/{project_id}/messages:send`, authenticated with a short-lived
OAuth token minted from the configured service account (`firebase.messaging` scope). The notice is
content-free: no message text, names or server/channel titles.

| Kind | Body text | `data` |
| --- | --- | --- |
| Mention | `Nueva mención` | `type=mention`, `server_id`, `channel_id`, `message_id` |
| Direct message | `Nuevo mensaje directo` | `type=direct_message`, `conversation_id`, `author_id`, `message_id` |
| Call ringing | `Llamada entrante` | `type=call`, `call_id`, `conversation_id`, `caller_id` |
| Call ring ended | `Llamada perdida` for `cancelled`, `no_answer`, `disconnected`, `transport_unavailable`; `Llamada finalizada` for `answered`, `rejected` | `type=call_ended`, `call_id`, `conversation_id`, `caller_id`, `outcome` |

The title is `Discordia`. Android devices receive a `notification` message with
`android.priority=HIGH`, `ttl=600s`, `notification.channel_id=discordia-activity` and
`notification.tag=<message_id>`, so the system displays it when the app is in the background or
closed. Web devices receive a **data-only** message (title and body inside `data` as `title`/`body`)
with `webpush.headers.TTL=600` and `Urgency=high`; the service worker displays it only when no
visible app window exists and opens/focuses the app on click. The `message_id` tag makes an
at-least-once duplicate replace the earlier notice instead of stacking.

Call notices use `call_id` as the tag, so the ended notice replaces the ringing one on the device:

| | Android `notification` message | Web data-only message |
| --- | --- | --- |
| Ringing | `android.priority=HIGH`, `ttl=30s`, `notification.channel_id=discordia-calls`, `notification.tag=<call_id>` | `webpush.headers.TTL=30`, `Urgency=high` |
| Ring ended | `android.priority=HIGH`, `ttl=600s`, `notification.channel_id=discordia-call-status`, `notification.tag=<call_id>` | `webpush.headers.TTL=600`, `Urgency=high` |

Because Android shows `notification` messages itself, a ringing call is announced while the app is
in the background **or closed**, and the replacing notice stops the ring sound without running app
code. A force-stopped app receives nothing (operating-system rule). The notice never names the
caller, and it has no answer buttons: answering happens in the app.

Delivery outcomes:

- Success deletes the pending delivery. Notifications keeps no per-message delivery history.
- A ringing delivery is retried only while its `ring_deadline` has not passed.
- `UNREGISTERED`, `INVALID_ARGUMENT` and `SENDER_ID_MISMATCH` delete the device registration.
- `429`, `5xx`, timeouts and transport errors retry after 5 s, 30 s and 2 min (four attempts). Work
  older than 10 minutes is dropped without sending.
- Authentication or configuration failures are logged without credentials and retried the same way.

A worker claims due work with `FOR UPDATE SKIP LOCKED` and a 30-second lease, re-checks policy,
sends outside any transaction and records the outcome. A crash after FCM accepted a request can
resend the same notice; the tag dedupes it visually. FCM acceptance does not prove display.

## Persistence and lifecycle

Notifications adds **one migration, V8**, with `push_settings`, `push_devices` and
`push_deliveries`. Deliveries reference their device and cascade with it; mention deliveries also
reference the source membership and cascade with membership purge. Channel and server deletion purge
remove pending deliveries in bounded batches before acknowledging. Readiness requires V8, the three
tables, their indexes and the direct-message and session-revocation listeners.

Call ringing adds **one migration, V9**: `push_deliveries` accepts the kinds `call` and
`call_ended` (reusing `message_id` for the call, `conversation_id`, and `author_id` for the caller)
and gains nullable `call_outcome` and `expires_at`. Readiness then requires V9 and the private-call
listener. Communications adds **one migration, `0017_private_call_ring_events`**, admitting the two
event types in the strict `message_outbox` validator.

## Clients

- **Android** (`expo-notifications`): request the Android 13+ notification permission after login
  when it is undetermined, create the `discordia-activity` channel, register the native FCM token
  (`getDevicePushTokenAsync`) and re-register on token refresh. Foreground notifications are not
  shown. Tapping opens the mentioned channel or the direct conversation. The build needs a fixed
  `android.package` and the Firebase `google-services.json` supplied at build time (not committed).
- **Web** (Firebase JS SDK `getToken` with the app's service worker and VAPID key): ask for browser
  permission only from a user action in notification settings, then register. The service worker
  shows data messages only without a visible app window. Firebase Web configuration is public build
  configuration (`VITE_FIREBASE_*`); when it is absent the Web push controls are hidden.
- Both: the settings switch reads and writes `push_enabled`; logout deletes the installation's
  registration before revoking the session.
- **Calls, Android**: create `discordia-calls` (maximum importance, vibration, the bundled ring
  sound, which lasts at most the 30-second ring) and `discordia-call-status` (low importance,
  silent). Tapping either notice opens the caller's conversation; the calls socket reconnects and
  the existing incoming-call controls appear while the call still rings. The app removes call
  notices when it returns to the foreground. A new sound resource means a rebuilt binary.
- **Calls, Web**: the service worker shows `Llamada entrante` with `requireInteraction` only without
  a visible app window. `call_ended` closes it; a missed outcome leaves `Llamada perdida` and a
  handled one leaves nothing. Clicking focuses or opens the app on the caller's conversation.

## Configuration and rollout

| Owner | Variable | Purpose |
| --- | --- | --- |
| Notifications | `PUSH_NOTIFICATIONS_ENABLED` | Default `false`. Enables the routes, delivery recording and the FCM worker |
| Notifications | `FCM_SERVICE_ACCOUNT_BASE64` | Runtime-only secret: Base64 of the Firebase service-account JSON. Required when enabled; never logged |
| Web build | `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_VAPID_KEY` | Public Firebase Web app configuration |
| Android build | `GOOGLE_SERVICES_JSON` | Build-time path to the Firebase Android `google-services.json` |

Rollout: apply Notifications V8, deploy Notifications (it declares the direct-message queue), then
apply Communications MongoDB migration `0015_direct_message_events` (it relaxes the `message_outbox`
validator for the scope-free event) and deploy Communications so its mandatory-routed event always
has a queue, then the clients, then set `PUSH_NOTIFICATIONS_ENABLED=true`. While the queue is missing,
Communications keeps the event pending with durable retry; Notifications drops it once stale. Rollback: turn the flag off (pending work stops, registrations
stay) and keep V8. Call ringing follows the same order: Notifications V9 and deploy (it declares the
private-call queue), then Communications `0017` and deploy, then the clients (Android needs a new
binary). It adds no environment variable and uses the same gate; keep V9 and `0017` on rollback. Communications can keep publishing; Notifications acknowledges the event without
delivery while push is disabled. Installed-device and browser acceptance with the real Firebase
project are separate from automated tests, which use local FCM and token stubs.
