> English translation of [`0014-synchronous-internal-calls.md`](0014-synchronous-internal-calls.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0014: Synchronous internal calls between services

- Status: Accepted
- Date: 2026-12-04
- Recorded after the fact: every call below already exists in source. This record
  lists them and states, for each one, the reason the repositories support. It does
  not describe a discussion held at the time, and it changes no behavior.

## Context

The course makes communication between backend services asynchronous by default. A
synchronous call is allowed when the flow needs an immediate answer to complete the
operation the user requested, and each such call must be justified in an ADR.
[System architecture](../system-architecture-en.md) states the same rule: synchronous
HTTP only when an immediate user-facing decision or result is required.

Asynchronous flows are covered by [ADR 0013](0013-cross-service-consistency-en.md). This
record covers the other side: every `/internal/v1/*` endpoint in Users, Servers,
Communications and Notifications as of `origin/main` on 2026-12-04. There are fourteen
endpoints and fifteen caller and callee pairs. Notifications exposes none.

Earlier records already justify some of them one at a time; the table cites them.

## Decision

A synchronous internal call is accepted when both conditions hold:

1. The caller cannot complete a request a user is waiting on without the answer.
2. The answer is a current decision that only the owner can give, and acting on an
   older copy would let someone do or see what they are no longer allowed to.

Calls that meet both are **justified**. Calls made while delivering an event, with no
user waiting, are listed as **delivery-time** with the reason the source gives. Calls
that meet the first condition but return slowly changing reference data, for which an
event-fed copy is a comparable design, are listed as **candidates** to become
asynchronous. They are recorded as they are; nothing is reclassified to look justified.

All fourteen share these properties, verified in source:

- None is routed by the Gateway. Kong only declares `/api/v1/*`, `/ws`, `/livez` and
  `/readyz` routes (`discordia-gateway/config/kong.yaml`).
- The session-validation call carries the Gateway service credential. The other
  thirteen carry the shared internal service credential in a configured header.
  Requests carry identifiers only: no end-user token and no message content.
- Each client sets a bounded timeout and fails closed: a timeout, an error status or a
  malformed body is treated as "unavailable", never as permission.
- None asks the callee to change business data for the caller. The caller commits its
  own write only after the answer ([ADR 0013](0013-cross-service-consistency-en.md)).

### Inventory

Callers: **G** Gateway, **C** Communications, **N** Notifications, **S** Servers.

#### Provided by Users

| # | Endpoint | Caller | When it is called | Why the caller needs the answer now | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | `POST /internal/v1/session-validations` | G | Every protected HTTP request and WebSocket handshake | A logout, suspension or password reset must reject the very next request. The token alone cannot show that. Users also records its own daily activity fact here. Recorded in Gateway [ADR 0002](../../../discordia-gateway/docs/adr/0002-session-enforcement-en.md) and Users [ADR 0002](../../../discordia-users/docs/adr/0002-session-validation-refresh-and-revocation-en.md) | Justified |
| 2 | `POST /internal/v1/contact-decisions` | C | Sending a direct message or attachment; starting or answering a private call | A block must apply to the next contact attempt across messages and calls. Recorded in Users [ADR 0010](../../../discordia-users/docs/adr/0010-directed-user-blocks-en.md), which also rejects copying blocks into Communications | Justified |
| 3 | `POST /internal/v1/account-existence` | C | A direct message to a recipient with no existing conversation; a private attachment upload | Communications must not create durable private history for an identifier that is not an account. The answer is a boolean and changes only when an account is created | Candidate |
| 4 | `POST /internal/v1/activity-preferences` | C | A presence subscription, and each later refresh of that observation | An invisible user must never be shown as active, so Communications reads the current choice instead of trusting an event. The refreshes have no user waiting | Candidate |

#### Provided by Servers

| # | Endpoint | Caller | When it is called | Why the caller needs the answer now | Verdict |
| --- | --- | --- | --- | --- | --- |
| 5 | `POST /internal/v1/channel-access-decisions` | C | Subscribing to a channel, sending, editing and moderating messages, reacting, searching, joining and speaking in voice, opening the unread feed | The course requires channel access to be validated against the user's roles before admission. Servers owns membership, roles, overrides, mutes and suspension. Recorded for voice in Servers [ADR 0004](../../../discordia-servers/docs/adr/0004-voice-channel-admission-en.md) | Justified |
| 5 | Same endpoint | C | Before each protected live delivery to an open subscription | A revocation event can lag; the recheck keeps a message from reaching someone who has just lost access. No user is waiting, and it costs one request per local subscriber per delivery | Delivery-time |
| 5 | Same endpoint | N | Marking a channel read; reading the server unread snapshot; marking all read | Read state must not be written or disclosed for a channel the user cannot currently see. Notifications holds no permission data | Justified |
| 6 | `POST /internal/v1/server-navigation-access-decisions` | C | Opening a navigation or settings watch; recording a foreground activity observation | Only current members may watch a server or be counted as active in it. Contract: [server navigation v1](../contracts/server-navigation-v1.md); extended by Servers [ADR 0010](../../../discordia-servers/docs/adr/0010-server-settings-contract-en.md). The same check is repeated at delivery time when an invalidation arrives | Justified |
| 7 | `POST /internal/v1/channel-mention-decisions` | C | Sending a message that contains mention tokens | Servers decides which mentions the author may use and which members receive them. The allowed mentions are stored with the message, so the answer cannot arrive after the send | Justified |
| 8 | `POST /internal/v1/server-metrics-access-decisions` | C | Reading a server's activity metrics | Only a current owner or administrator may read them; Communications holds the counts but not the roles | Justified |
| 9 | `POST /internal/v1/user-server-scopes` | C | A session socket identifies itself | The socket cannot be marked ready before Communications knows which servers it may receive events for. After that, the list is kept current from `servers.membership_changed.v1` | Justified |
| 10 | `POST /internal/v1/server-audience-decisions` | C | Relaying a live event restricted to a permission or a channel | Authorization is decided when the event is delivered, so a member demoted after publication is denied. No user is waiting. On failure nobody receives the payload and clients re-read. Recorded in [ADR 0008](0008-payload-dispatch-live-updates-en.md) | Delivery-time |
| 11 | `POST /internal/v1/custom-emoji-decisions` | C | Adding a reaction that uses a custom emoji | A deleted emoji must not be used in a new reaction, and Communications stores the returned name with the reaction. The catalog changes only when it is edited | Candidate |
| 12 | `GET /internal/v1/servers/{server_id}/forbidden-words` | C | Every channel message send and edit | The filter must use the list as it was last saved. The list is versioned and changes only when it is edited | Candidate |

#### Provided by Communications

| # | Endpoint | Caller | When it is called | Why the caller needs the answer now | Verdict |
| --- | --- | --- | --- | --- | --- |
| 13 | `POST /internal/v1/channel-sequence-validations` | N | Marking a channel read up to a sequence | Notifications learns of messages through events and can be behind. Without the answer it would either refuse to mark a message the user is looking at or accept a sequence that does not exist | Justified |
| 14 | `POST /internal/v1/message-report-target-decisions` | S | Creating a moderation report about a message | The report is stored with the message's author and creation time, which only Communications holds, and an unknown message must be refused in the same response | Justified |

### Delivery-time calls

Rows 5 (second use), 6 (repeat) and 10 run while Communications handles an event, not
a request. They do not meet the course's condition of a waiting user. The source
justifies them by confidentiality: the alternative is to deliver on the strength of an
event that may be late. Their cost is a request to Servers during fan-out, and for
row 5 one request per local subscriber per delivered message, which
[engineering standards](../engineering-standards.md) warn against as a chatty chain.
They are accepted as they are and recorded as the first place to look if Servers load
or delivery latency becomes a problem.

### Candidates to become asynchronous

For these four the caller does need the value during a user's request, but the value
is reference data rather than a current authorization decision. The source documents
why the call exists; it does not document why an event-fed copy would be insufficient.
No justification is added here beyond what the source states.

| # | Call | What an asynchronous design would need | What it would cost |
| --- | --- | --- | --- |
| 12 | Forbidden words | A Servers event carrying the list and its `forbidden_words_version`, and a per-server copy in Communications | A message sent just after an edit could be checked against the previous list until the event arrives |
| 11 | Custom emoji decision | A Servers event carrying catalog changes, and a per-server copy in Communications | A reaction could use an emoji for a moment after its deletion |
| 4 | Activity preferences | Applying the value that `users.activity_preference_changed.v1` already carries, with a durable copy and an initial load | A stale copy could show an invisible user as active, which the current design refuses to risk |
| 3 | Account existence | A new Users event for account creation, and a copy of account identifiers in Communications | A first message to an account created moments earlier could be refused |

Until one of these is redesigned, a Servers or Users outage stops the operation in the
"When it is called" column, with an unavailable error and no partial write.

## Alternatives discarded

These are the technically comparable designs for the justified calls and the reason
each is not the choice. They are not a record of options evaluated at a past date.

- **Replicating permissions and membership into each consumer through events.**
  Communications and Notifications would decide access from their own copy. A copy
  that lags a revocation admits or discloses after access was removed, and the
  permission model (roles, hierarchy, channel overrides, mutes, suspension) would be
  implemented in three services. System architecture keeps permission truth in
  Servers only.
- **Caching positive decisions for a short time.** It trades the same staleness for
  fewer requests. Gateway [ADR 0002](../../../discordia-gateway/docs/adr/0002-session-enforcement-en.md)
  rejects it for session validation, and system architecture states that
  `access_version` is not an authorization lease.
- **Putting authorization claims in the access token.** The Gateway already verifies
  the token offline; roles in it would stay valid until the token expires, and the
  token would grow with every server a user joins.
- **Letting the Gateway aggregate or authorize.** Kong cannot inspect commands after
  a WebSocket upgrade and system architecture excludes domain authorization and
  response aggregation from it.
- **Reading another service's database.** Excluded by the persistence contract.
- **Accepting the command and validating it later through events.** For a message
  send, a report or a read marker, the user would get a success that a later event
  takes back. The current flows refuse before writing instead.

## Consequences

- Communications depends on Servers at runtime for every channel operation, and on
  Users for private contact. When the owner is unreachable those operations return an
  unavailable error; channel messaging and direct messaging fail independently.
- Gateway depends on Users for every protected request.
- Each internal endpoint is a contract between two repositories and must be deployed
  provider first. The shared internal credential must be configured in every caller
  and provider.
- A new synchronous call needs a row in this table with its verdict, or its own ADR.
  A call that returns reference data should start as an event-fed projection.
- Retry and circuit-breaker behavior for these calls is outside this record.
- This inventory is a snapshot. It goes stale when an endpoint is added or removed;
  the search that produced it is `/internal/v1` in each service's source.
