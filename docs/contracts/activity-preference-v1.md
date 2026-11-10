# Activity preference v1

Users owns the manual preference. Communications owns effective presence and socket
visibility; it must not expose the manual choice as a profile-name field.

```mermaid
sequenceDiagram
    participant Client
    participant Users
    participant DB as Users PostgreSQL
    participant Broker as RabbitMQ
    participant Communications
    Client->>Users: PATCH own profile via Gateway
    Users->>DB: Lock profile; commit preference, revision and outbox
    Users-->>Client: Persisted profile
    Users->>Broker: Confirmed preference event (retry on failure)
    Broker-->>Communications: Event (duplicates and reordering possible)
    Communications->>Users: Internal batch snapshot at startup and recovery
```

`POST /internal/v1/activity-preferences` uses the existing internal service credential
and accepts `{"user_ids": ["<uuid>"]}` with 1–50 IDs. It returns an array containing
only existing profiles: `{"user_id":"<uuid>","activity_preference":"automatic",
"activity_preference_version":"1"}`. Revisions are decimal strings. The values are
`automatic`, `do_not_disturb`, and `invisible`.

Users emits `users.activity_preference_changed.v1` on the existing durable topic
exchange `discordia.events`, using the event type as routing key. The envelope has
`id`, `type`, `occurred_at`, and `payload`; the payload has exactly the three fields
above. A database transaction commits the event and preference together; repeated
values create no event. Publication is at least once, with a stable event ID. Broker
confirmation is not consumer or socket delivery. Consumers tolerate duplicate IDs,
ignore older revisions, query the initial state, and requery Users after an interruption:
an isolated event cannot prove synchronization.

Apply the Users migration before its new runtime. Provision Communications' durable
queue and binding and its publish/consume permissions before starting the new Users
runtime with RabbitMQ credentials; otherwise mandatory routing leaves events pending
and retries continue. Existing RabbitMQ settings and internal credentials are reused.
Migration defaults support older profile writers, but their exact-revision readiness
probe rejects the upgraded schema. Prefer forward repair; downgrade is guarded against
loss of preferences, revisions, or retained events. This contract does not implement
presence calculation, WebSocket distribution, or notification suppression.
