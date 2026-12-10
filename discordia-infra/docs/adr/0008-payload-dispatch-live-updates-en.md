> English translation of [`0008-payload-dispatch-live-updates.md`](0008-payload-dispatch-live-updates.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0008: Payload dispatch for live updates

- Status: Accepted
- Date: 2026-11-16
- Issue: DIS-386 (parent DIS-385)

## Context

Users expect what concerns them to change on screen as it happens. Discordia
reached that only for chat, calls, voice and presence. Everything else relied on
substitutes for polling: re-reads on window focus, visibility, foreground and
route focus; manual refresh controls on most screens; a 30-second platform-status
poll ([ADR 0007](0007-platform-status-ownership-and-polling-en.md)); and timed
re-checks inside Communications for voice permission, presence and unread
visibility. About twenty resources had no push at all.

The push that did exist for navigation, settings and unread
([ADR 0006](0006-live-unread-notifications-en.md),
[navigation v1](../contracts/server-navigation-v1.md)) sends a content-free hint
and the client re-reads over HTTP. That keeps authorization trivially with the
owner, but it costs one protocol, one socket and one recovery state machine per
feature, and every change still costs a read per connected client.

## Decision

Deliver changes as **payload-carrying dispatch events on one session socket**,
the model Discord's gateway uses. The owning service builds the client payload
and names the audience in the mutation transaction; Communications relays it
over the existing Gateway `/ws` route to the sockets in that audience; the client
patches its local state without an HTTP read. The wire contract is
[realtime gateway v1](../contracts/realtime-gateway-v1.md).

Supporting decisions:

- **The owner builds the payload; Communications is a generic relay.** The
  payload is opaque to Communications, so no domain rule or data shape leaves its
  owner and a new event needs no Communications change.
- **Audience is resolved at delivery time.** Membership comes from a local
  registry; permission and channel audiences are decided by Servers for the
  locally connected members, in one batched call per event, failing closed to a
  content-free resync.
- **No resume and no replay buffer.** Every break (lost queue, failed write,
  poison event, sequence regression, offline client) ends in reconnect, ready and
  one HTTP re-read of what is mounted. HTTP stays the first load and the repair;
  it is never driven by a clock, focus or a button.
- **One new session socket; existing payload protocols keep their sockets.**
  Channel messages, direct messages, calls and voice already carry payloads and
  have their own acknowledgement rules. They gain automatic reconnect only.
- **Live events ride the existing `discordia.events` exchange** on an exclusive
  queue per Communications process, separate from the durable revocation queue.

## Alternatives considered

- **Keep hints and re-read automatically.** Smallest change and no payload
  authorization, and it would also remove the buttons. Rejected because the
  product decision is the Discord model: no read per change per client, one
  protocol instead of one per feature, and updates that do not depend on a
  second request succeeding.
- **Resume with a per-session replay buffer (Discord's `RESUME`).** Avoids the
  re-read after a short disconnect. It needs a buffer shared by two
  Communications processes or sticky reconnects, retention rules and a
  per-recipient contiguous sequence. Re-reading the mounted screen is bounded and
  already exists, so the buffer is not justified for this project.
- **Per-recipient fan-out in the owner.** Servers would publish one event per
  authorized user. It keeps authorization entirely in one place but multiplies
  outbox rows by membership size and makes the owner track who is connected.
- **A dedicated exchange, as unread v1 did.** Isolation is obtained here with a
  separate exclusive queue and exact bindings; a fourth exchange adds broker
  permissions without removing a failure mode.
- **Communications enriches hints by calling the owner.** Recreates a chatty
  synchronous chain and moves response shaping out of the owner.
- **Consolidating every protocol onto one socket.** Would rewrite four working
  protocols whose error frames have no correlation IDs, for no visible gain.

## Consequences

- This ADR supersedes the *hint plus HTTP re-read* delivery choice of ADR 0006
  and of navigation v1, and the *polling* choice of ADR 0007 (platform status).
  Their ownership decisions stand. Each remains in force until the issue that
  replaces it ships (DIS-388 navigation and settings, DIS-391 unread and
  platform status).
- A member whose permission was just revoked can receive one administrative
  payload if the revocation commits after the audience check for an event
  already in flight. The window is one outbox latency; the revocation's own
  events then correct the client. Data that cannot tolerate this window must not
  be sent as payload and uses a resync event instead.
- Event names and payload shapes become a public contract across seven
  repositories. Payloads reuse the owner's HTTP representation; owners and
  clients share fixtures; changes require a new event version.
- A per-server `live_seq` is added to Servers. It is not contiguous per client
  and is not an authorization lease.
- Clients hold more state logic (one patch handler per event) and lose every
  refresh control and focus-driven read.
- A broker outage delays events and closes session sockets; clients show
  "Reconectando…" and converge when it returns. Authoritative HTTP and channel
  admission still enforce current access throughout.
- Operating-system push for backgrounded devices is unaffected and remains
  defined by [push notifications v1](../contracts/push-notifications-v1.md).

## Verification

DIS-386 changes documentation only. Two-process fan-out, queue loss, audience
denial, sequence regression, reconnect convergence, Web and Android behavior and
the absence of refresh controls are evidence owed by DIS-387 to DIS-394 as listed
in the contract. This ADR does not claim those behaviors are implemented.
