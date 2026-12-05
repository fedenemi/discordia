> English translation of [`0009-resilience-of-synchronous-calls.md`](0009-resilience-of-synchronous-calls.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0009: Retry and circuit breaker for synchronous calls between services

- Status: Proposed; it becomes Accepted when the WP-15 pull requests merge
- Date: 2026-12-04
- Work package: WP-15 of the 2026-12-03 requirements audit

## Context

The course requires calls between services to handle transient failures and
recommends retry with exponential backoff and a circuit breaker against failure
cascades, with the choice justified in an ADR.

Before this decision every synchronous call between Discordia services had a
timeout and failed closed, and nothing else. One slow or restarting dependency
therefore turned directly into user-visible failures:

- Communications asks Servers or Users for a decision before most realtime and
  messaging operations (`discordia-communications/app/integrations/`).
- Notifications asks Servers and Communications before it marks a channel read
  or builds the unread snapshot
  (`discordia-notifications/.../integration/ChannelReadHttpAdapters.kt`).
- The services run on a platform that stops idle instances. The 2026-12-03 audit
  found the unread snapshot failing in production with a read timeout while a
  dependency was starting.

Two properties of these calls shape the decision. They answer authorization
questions, so an unavailable dependency must keep meaning "denied" or
"unavailable", never "allowed". And each caller already works under a bound (a
response timeout or a request deadline) that a retry must not silently extend.

## Decision

Guard the idempotent synchronous reads of Communications and Notifications with
**retry with exponential backoff and jitter** and **one circuit breaker per
dependency**, implemented as a small module inside each service.

| Rule | Communications | Notifications |
| --- | --- | --- |
| Module | `app/integrations/resilience.py` | `integration/ProviderResilience.kt` |
| Calls covered | Seven Servers decision endpoints, the Servers forbidden-words read, three Users decision endpoints | Servers channel-access decision, paged Servers visibility decision, Communications sequence validation |
| Transient failure | Connection error, timeout, HTTP 502/503/504 | I/O error, timeout, HTTP 502/503/504 |
| Final answer, never retried | Every other response, including all 4xx, 429 and 500 | Every other response, including all 4xx and 500 |
| Attempts (default) | 3, `RESILIENCE_RETRY_MAX_ATTEMPTS` | 3, `CHANNEL_READ_RETRY_MAX_ATTEMPTS` |
| Backoff (default) | Bound doubles from 0.1 s to at most 1 s; the wait is drawn from the upper half of the bound | Bound doubles from 100 ms to at most 1000 ms; the wait is drawn from the upper half of the bound |
| Time bound | A budget for the whole read, 4 s by default and never below the dependency's own timeout; an enclosing caller deadline still cancels the read | All attempts and waits share the response timeout or the unread deadline the caller already had |
| Breaker opens after | 5 consecutive transient attempts | 5 consecutive transient attempts |
| Breaker stays open | 10 s, then one probe | 10 s, then one trial call |
| Breaker scope | One per dependency (Servers, Users), per process | One per provider (Servers, Communications), per process |

Rules common to both:

- **Only reads are retried.** Each covered call was checked against the owning
  router and changes no state there. Provider writes (attachment storage, metric
  export, FCM, SMTP) are sent once or follow their own stored schedules.
- **The outcome does not change.** Exhausted retries and an open breaker end in
  the failure branch each adapter already had: Communications denies or raises
  its existing unavailable error, Notifications answers its existing sanitized
  `503`. The policy never grants access and adds no status, body or header.
- **Any answer closes the breaker.** A 4xx or 500 proves the dependency is
  reachable, so it resets the failure count.
- **State changes are logged at Warn** with the dependency name only.
- **Thresholds are validated settings** with the defaults above; an invalid
  value stops startup.

## Alternatives discarded

This comparison was written with the decision, on 2026-12-04.

| Option | Why it was not chosen |
| --- | --- |
| Keep timeouts and fail closed only | It is the behaviour the audit found failing in production, and it does not meet the requirement. |
| Retry without a breaker | During a longer outage every request would wait for all its attempts, and the waiting requests would add load to a dependency that is trying to start. |
| A resilience library (Resilience4j in Notifications; a retry or breaker package in the Python services) | The policy is about 250 to 290 lines per service, and its two unusual rules are local: Notifications must fit every attempt inside a deadline the caller already holds, and Communications must surface failures in the exact form its adapters already translate to fail-closed results. The [engineering standards](../engineering-standards.md) ask for a new dependency only when ownership, operational cost and failure behaviour justify it. A library remains the option to revisit if a third service needs the same policy. |
| Retries or circuit breaking in the Gateway or a service mesh | Kong fronts client traffic only; service-to-service calls do not pass through it. A mesh or sidecar is not available on the deployment platform ([ADR 0011](0011-cloud-deployment-en.md)) and would be a new operated component. |
| Cache the last decision and serve it while the dependency is down | It would grant access from stale authorization data, which breaks the fail-closed rule the course and the contracts require for channel access. |
| Make the calls asynchronous | It removes the failure mode instead of handling it, but most of these calls need the answer to complete the request ([ADR 0014](0014-synchronous-internal-calls-en.md) lists each one and the candidates to become asynchronous). It is a larger change per call, not a substitute for guarding the calls that stay synchronous. |

## Consequences

- A short blip (a restarting instance, a 503 from the platform) no longer fails
  the user's request.
- During an outage, calls fail at once after the breaker opens instead of each
  waiting for its timeout. The worst-case latency of one failing read in
  Communications rises from one timeout to at most the 4 s budget until the
  breaker opens.
- After a dependency recovers, callers can keep failing closed for up to the
  open interval (10 s by default).
- Breaker state is in memory and per process. Each instance detects an outage
  and a recovery on its own, and a restart begins closed. The state is not part
  of `/readyz`.
- The breaker counts attempts, not logical reads: one read with three failed
  attempts adds three to the count.
- In Notifications, a retry of the access decision or the sequence validation
  can only follow a failure that arrived early, because a full timeout uses the
  whole shared bound.

Not covered by this decision:

- Servers calls Communications once, for message-report metadata
  (`discordia-servers/app/integrations/communications.py`). That adapter states
  that it never retries because a hidden retry would extend its bounded command
  deadline. It was left as it is.
- The Compose files do not map the new variables, so local stacks run with the
  defaults.
- No behaviour was measured against a real slow or starting dependency in the
  deployed environment; the policy is verified by tests with a controllable
  clock and by a local probe with real sockets.
