> English translation of [`0010-directed-user-blocks.md`](0010-directed-user-blocks.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0010: Directed user blocks and private contact decisions

- Status: Accepted
- Date: 2026-10-19

## Context

An account holder needs a way to stop a specific account from contacting them
privately, through direct messages and private calls. That preference is
between two accounts, so it is identity data, but it is enforced in
Communications, which owns message history, call state and the other admission
rules. The rule has to apply consistently to messages and calls, survive
repeated or concurrent requests, and must not tell the other account who
blocked it.

## Decision

Users persists each block as the directed pair `(blocker_user_id,
blocked_user_id)`. If A blocks B, a private contact attempt from B to A is denied;
A to B is not denied by that relation. A composite primary key provides durable
idempotency for repeated and concurrent requests, and a check constraint rejects
self-blocks. Both accounts remain referenced rather than copying profile data.

Gateway-authenticated callers can create, remove, inspect, and page only relations
they own. Block and unblock commands return empty `204` responses and are idempotent.
Listing is bounded and cursor-based. No operation deletes existing conversations,
ends calls, changes profiles, or reveals who blocked another account.

Communications asks Users synchronously whether an initiator may privately contact a
recipient. The service-only response contains only `allowed`; it does not return a
block row or actor identity. The endpoint uses a credential separate from Gateway
ingress. Communications must enforce a denied result before accepting a new direct
message or private call, while retaining ownership of message history, call state,
and its other admission rules.

## Alternatives and consequences

Storing blocks in Communications was rejected because account-to-account preference
is identity-owned and must apply consistently across messages and calls. Copying the
relation into each communication subsystem was rejected because independent replicas
could diverge after partial delivery. A synchronous Users decision provides one
current authority; the tradeoff is that Communications must fail closed or return a
dependency error when Users cannot answer.

Publishing block events remains a possible later optimization, but no cache or event
is introduced by this issue. Such a cache would need explicit freshness, invalidation,
and failover semantics before it could authorize contact.

The table starts empty and needs no backfill. Creation takes ordinary catalog and
foreign-key locks but does not rewrite `users`. Runtime access is limited to select,
insert, and delete. Downgrade drops all persisted block decisions and is intentionally
data-destructive; production rollback should restore code while retaining the forward
schema unless loss has been explicitly accepted.

## Compatibility and rollout

All HTTP operations are additive under existing version-one namespaces. Deploy the
`0002_user_blocks` migration before the Users application because readiness requires
that revision and table. Existing public clients are unaffected. Configure the same
internal credential in Users and its authorized Communications consumer before
enabling enforcement; never expose the private endpoint through Gateway as a client
route. Deploy Communications enforcement only after the Users decision endpoint is
reachable, then verify block, retry, reload, unblock, and both contact directions.
