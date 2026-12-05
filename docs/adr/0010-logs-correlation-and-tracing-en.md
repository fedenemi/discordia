> English translation of [`0010-logs-correlation-and-tracing.md`](0010-logs-correlation-and-tracing.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0010: Structured logs, request correlation and tracing

- Status: Accepted
- Date: 2026-12-04
- Work package: WP-11 of the 2026-12-03 requirements audit

## Context

The course requires structured logs with a configurable level (Error, Warn, Info,
Debug), and an APM tool that traces a request across services.

Before this decision the four backend services logged free text in four formats,
none had a level setting, and nothing tied a line in one service to the request
that caused it in another. The only telemetry was the optional Datadog export of
business gauges ([datadog.md](../observability/datadog.md)), which carries no
request data.

Three facts constrain the choice:

- Kong already sets `X-Request-ID` on every proxied request.
- Several consumers validate an exact four-member event envelope (`id`, `type`,
  `occurred_at`, `payload`), so a new envelope field is a breaking change.
- No tracing backend account exists, and the project owner has not chosen one.

## Decision

All four services follow one contract, described for operators in
[logs and tracing](../observability/logs-and-tracing.md).

1. **Logs are one JSON object per line on stdout**, with the same member names
   in every service, and a validated `LOG_LEVEL` setting (default `INFO`).
   Framework and access logs use the same formatter. Personal data, credentials
   and message bodies are not logged; identifiers and outcomes are.
2. **The request id is the correlation key.** Each service reads `X-Request-ID`,
   generates one when it is absent or malformed, binds it to every log line of
   the request, returns it in the response and forwards it on calls to other
   Discordia services. A WebSocket keeps the id of its handshake.
3. **Events carry the id as the AMQP `correlation_id` property**, not in the
   envelope. Consumers bind it when it is present.
4. **Tracing uses OpenTelemetry with OTLP over HTTP and is off by default.** A
   service starts an exporter only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set;
   otherwise it makes no network call. Only the standard `OTEL_*` variable
   names are used. When a span is active, its `trace_id` and `span_id` are added
   to the log line.
5. **Each service wires it with its own stack**: the OpenTelemetry SDK and
   instrumentation packages in the Python services, Micrometer Tracing bridged
   to OpenTelemetry in Notifications. There is no shared library.

## Alternatives discarded

This comparison was written with the decision, on 2026-12-04.

| Option | Why it was not chosen |
| --- | --- |
| Datadog APM (agent and `ddtrace`) | The services already export gauges to Datadog, but tracing needs an agent beside every instance or agentless intake with an API key in each service, and it binds the code to one vendor before the owner has chosen a backend. Datadog accepts OTLP, so this decision does not rule it out. |
| New Relic or another vendor agent | The same binding to one vendor, with no existing integration to build on. |
| A self-hosted collector and backend (Jaeger, Tempo) in the deployment | A new operated component on a platform chosen for having none ([ADR 0011](0011-cloud-deployment-en.md)). The local stack can still point `OTEL_EXPORTER_OTLP_ENDPOINT` at one. |
| W3C `traceparent` alone as the correlation key | It exists only while tracing is on. The request id works with tracing off and is already set by the Gateway. |
| A `request_id` field in the event envelope | It breaks every consumer that validates the envelope and would need a versioned event migration. |
| A shared logging library for the three Python services | The services share no package today, and the formatter is about a hundred lines. A shared package would add a release and versioning process for that. |
| Keep text logs and parse them downstream | Parsing rules would be per service and per framework, and a level setting would still be missing. |

## Consequences

- A request can be followed across services by one id with no tracing backend.
- Logs change format. Anything that parsed the previous text lines must read
  JSON instead.
- With tracing off the services behave as before, apart from the log format and
  the `X-Request-ID` response header.
- The contract is kept by convention in four codebases. A new member name must
  be added in each.

Not covered by this decision:

- No tracing backend is chosen or configured. Until the owner sets the `OTEL_*`
  variables in the deployment, the APM requirement is met in code only.
- Events published from an outbox after the request has ended do not carry the
  request id where storing it would need a schema migration.
- Kong, dashboards and alerts are unchanged. The Compose files do not map the
  new variables, so local stacks run with the defaults.
