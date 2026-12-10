# Logs and tracing

Users, Servers, Communications and Notifications share one logging, correlation
and tracing contract. [ADR 0010](../adr/0010-logs-correlation-and-tracing.md)
records why. Each service's README lists its own settings. The business gauges
exported to Datadog are a separate, optional feature: see [datadog.md](datadog.md).

## Log lines

Every service writes one JSON object per line to stdout.

| Member | Present | Content |
| --- | --- | --- |
| `timestamp` | Always | ISO-8601, UTC |
| `level` | Always | `DEBUG`, `INFO`, `WARNING` or `ERROR` |
| `logger` | Always | Logger name |
| `message` | Always | Text of the entry |
| `service` | Always | `users`, `servers`, `communications` or `notifications` |
| `request_id` | Inside a request, a WebSocket session or a correlated event | The correlation id below |
| `trace_id`, `span_id` | While a span is active | OpenTelemetry ids |
| `exception` | On a logged exception | Type and stack trace |

Other members may follow. Emails, tokens, passwords, message bodies, recovery
proofs and request bodies are never logged.

`LOG_LEVEL` sets the level per service. The default is `INFO`, and an invalid
value stops startup.

| Level | Used for |
| --- | --- |
| `ERROR` | A failure that prevented the operation |
| `WARNING` | An anomaly that did not prevent it, such as a retry or an open circuit breaker |
| `INFO` | An action started by a user or the system |
| `DEBUG` | Technical context for diagnosis |

## Following one request

1. Kong sets `X-Request-ID` on each request and the services return it in the
   response, so a client or a browser's network panel shows the id.
2. Search the logs of every service for `"request_id":"<id>"`.
3. Events published during the request carry the id as the AMQP `correlation_id`
   property, and the consumer logs it as `request_id`.

A service generates a UUID when the header is absent or is not 8 to 128
characters of letters, digits, `.`, `_` or `-`. A request that bypasses Kong
therefore still has an id.

## Tracing

Tracing is off until `OTEL_EXPORTER_OTLP_ENDPOINT` is set. With it unset a
service starts no exporter and makes no network call.

| Variable | Purpose |
| --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Base URL of an OTLP/HTTP collector. Setting it turns tracing on. |
| `OTEL_EXPORTER_OTLP_HEADERS` | `key=value` pairs for the collector, for example its API key. Treat it as a secret. |
| `OTEL_SERVICE_NAME` | Defaults to `discordia-<service>` |
| `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG` | Standard OpenTelemetry sampling settings |

Set the same endpoint in all four services to see one trace across them. No
backend is configured in the deployed environment; choosing one and setting
these variables is an owner decision.
