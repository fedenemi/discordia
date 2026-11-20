# Private calls v1

Communications coordinates calls between the two participants of an existing DM.
It carries no media. Client UI, audio capture, foreground/background behavior and
audible WebRTC acceptance belong to the separate Web/Android integration.
Ringing a device whose app is hidden or closed belongs to Notifications push, fed by
the [background ringing events](#background-ringing-events) below.

## Admission and ownership

Use the existing Gateway `/ws`. Identity comes only from trusted Gateway headers.
After personal broker binding, `call.ready.v1` supplies a temporary `endpoint_id`
for this socket. It is public call identity, never a login-session ID. Receive
controls independently of the selected DM or server channel. Existing DM and
voice protocols remain separate; older clients may ignore `call.*` frames.

Start requires an existing conversation, current participant membership and an
allowed Users decision from caller to recipient. Acceptance repeats that direction's
contact check. Uncertain decisions fail closed; a block does not terminate an
already active call. Every other command/delivery still checks conversation and
call ownership. Users and session IDs are never accepted in command bodies.
The contact decision reflects Users' read; a block committed afterward applies
to the next admission check. There is no distributed transaction with Users.

One ringing or active private call reserves both users across all instances.
Ringing reaches every admitted recipient socket. First valid acceptance selects
one; its other tabs observe the winner. Only the caller endpoint and selected
recipient endpoint can signal or end an active call. Another login session is
not ended by a call ending. Server voice occupancy is independent.

## Commands and replies

All IDs are UUID strings. Unknown fields and invalid negotiation shapes are rejected.

| Command `type` | Fields besides `type` and `request_id` |
| --- | --- |
| `call.start.v1` | `conversation_id` |
| `call.accept.v1` | `call_id` |
| `call.reject.v1` | `call_id` |
| `call.end.v1` | `call_id`; cancel ringing as caller, hang up active as selected peer |
| `call.sync.v1` | Optional `call_id`; omission reads the user's current live call or null |
| `call.signal.v1` | `call_id`, `signal` using existing bounded offer/answer/ICE shapes |

Example:

```json
{"type":"call.start.v1","request_id":"11111111-1111-4111-8111-111111111111","conversation_id":"22222222-2222-4222-8222-222222222222"}
```

Control replies are `call.ack.v1` with the same `request_id` and `call` (or null
for an empty sync). Live notices are `call.state.v1` with `call`. State contains:
`id`, `conversation_id`, `caller_id`, `callee_id`, `caller_endpoint`, nullable
`callee_endpoint`, `state`, `revision`, `created_at`, `ring_deadline`, nullable
`ended_at` and `reason`. Dates are UTC ISO strings. Apply the greatest revision
for each call ID; state is `ringing → active → ended` or `ringing → ended`.

The caller makes the initial offer after acceptance. Signal delivery contains
`call_id`, `source_endpoint`, `target_endpoint`, call `revision` and `signal`.
The server selects the other endpoint; clients cannot supply a destination.
`call.signal_ack.v1` confirms broker publication with `request_id` and `call_id`,
not receipt or established audio. SDP is bounded to 16,384 characters; ICE
candidate text to 4,096. No negotiation body is logged or stored.

Errors are `call.error.v1` with `code` and, when parsed, `request_id`:
`invalid_request`, neutral `not_found`, `busy`, `conflict`, `unavailable`, or
`delivery_unavailable`. A control ACK precedes publication: delivery failure
after an ACK does not undo the call decision. Sync its current state rather than
starting again. A failed signal publication ends participation and requires a
fresh explicit call; negotiation is never replayed.

## Races, deadlines and recovery

Start `request_id` is an idempotency key scoped to the caller. Matching retries
recover retained current state, even after termination or from another socket;
they never transfer ownership. Changed conversation input conflicts. Ended
records are retained at least 24 hours before asynchronous TTL cleanup. Do not
automatically repeat an uncertain mutation after reconnect or retention expiry.
Reconnect gets a new endpoint; use sync to resolve the old call.

Acceptance uses a shared revision condition. A second answering endpoint gets
conflict. Reject racing with acceptance returns the winning state, which may be
active; an ACK is not a promise that the requested transition won. Caller end
and selected disconnect also terminate an acceptance that wins that race.
An ended call cannot be revived; repeated termination returns its current result.

The fixed ring deadline is 30 seconds; offline recipients use the same no-answer
outcome. Independent 15-second selected-endpoint leases handle process crashes.
The process renews local endpoints every five seconds while their socket identity
remains current and a state-hint publication receives bounded broker confirmation.
An apparently open AMQP connection alone does not renew the lease.
WebSocket transport detects remote disconnect; leases do not
replace its network liveness detection. Reconciliation and expiry run every five
seconds in batches of at most 100 due calls. A deadline is also checked during
commands and state reads; TTL never decides whether a call is active.

End reasons: `rejected`, `cancelled`, `hung_up`, `no_answer`, `disconnected`, and
`transport_unavailable`. Missing state hints are repaired by authorized periodic
reads. Broker/listener loss withdraws call admission and closes affected sockets
with 1013; fresh admission is required. Logout revocation uses the existing
session consumer and 1008 closure. A modified client could keep established peer
media running: honest clients must close tracks and peer connections themselves.
Community membership loss preserves private-only sockets. Dispatching a community
command, including notifications, marks a mixed socket before admission awaits;
it keeps the existing community eviction policy until disconnect. Session revocation
still closes both kinds. Clients should keep private calls on their own socket.

## Background ringing events

Ringing reaches only open sockets. So that Notifications can ring the callee's other
devices through push, each write that starts or stops ringing also inserts one outbox
row, in the same MongoDB transaction as the call document:

| Event (`discordia.events`, type as routing key) | Staged when | Payload besides `call_id`, `conversation_id`, `caller_id`, `callee_id` |
| --- | --- | --- |
| `communications.private_call_ringing.v1` | `call.start.v1` creates a new call | `started_at`, `ring_deadline` |
| `communications.private_call_ring_ended.v1` | the call leaves `ringing` | `ended_at`, `outcome` |

`outcome` is `answered` for an acceptance and otherwise the end reason: `rejected`,
`cancelled`, `no_answer`, `disconnected` or `transport_unavailable`. Ending an already
active call stages nothing, and a start retry that recovers the retained call stages
nothing. Admission is unchanged: the event exists only for a call that passed DM
membership and the Users contact decision, so a blocked caller never rings a device.

The transaction only pairs the two documents; the unique reservation index and the
revision predicate still decide races. A losing concurrent transition is aborted by
MongoDB, retried, and then observes the winner exactly as before, so every call has
one ringing event and at most one ring-ended event. The existing outbox worker
publishes both with confirms, mandatory routing and durable retry. Payloads carry no
endpoint ID, lease, `request_id`, SDP or ICE. The canonical examples live in
`tests/fixtures/dis-396`, and the consumer rules are in the
[push contract](../../discordia-infra/docs/contracts/push-notifications-v1.md#private-call-ringing-events).

Apply **one new Communications migration**, `0017_private_call_ring_events`, before
deploying this version: it admits both event types in the strict `message_outbox`
validator, and without it the call write would abort with its event. Deploy
Notifications first so the mandatory-routed events have a queue. No environment
variable, package, index or runtime grant is added.

## Migration, rollout and verification

Apply **one new Communications migration**, `0010_private_calls`. Reconcile
Infra bootstrap first: runtime needs find/insert/update/listIndexes on
`private_calls`, without remove or schema administration. This enables exact
partial reservation-index readiness. No new environment variables or packages;
reuse `USERS_BASE_URL`, internal service credentials, existing RabbitMQ settings
and distinct per-instance revocation queue names.

Drain old instances, reconcile grants, run one migration job, and replace both
Communications processes with compatible images. Old images reject the new
migration history; rollback requires a compatible forward fix, not removal of
migrations or weakened indexes. Deploy compatible call clients separately.

Run repository lint/format/tests, then the isolated real-stack assertion:

```bash
bash tests/integration/assert-direct-flow.sh --private-calls --database-tests
```

The runner owns temporary storage and interrupts only its own RabbitMQ. It checks
two personal bindings, device races, synthetic negotiation, rejection, offline
timeout, blocks, logout and broker loss/recovery. Optional test-only
`DISCORDIA_USERS_ROOT`, `DISCORDIA_GATEWAY_ROOT` and `DISCORDIA_COMMUNICATIONS_ROOT`
select compatible source contexts. MongoDB tests verify reservations, leases,
validator restrictions and runtime grants; synthetic signals do not prove audio.

See [ADR 0006](adr/0006-private-call-coordination.md) for alternatives and costs.
