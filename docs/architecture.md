# Initial architecture

## Purpose

`discordia-backoffice` is an internal web application for Discordia staff. Its scope differs from
the public mobile and web clients: it focuses on administrative platform operations, not the daily
functions of communities or messaging.

The backoffice will consume services exclusively through `discordia-gateway`. It must not know the
private addresses of individual microservices.

## Folder boundaries

### `src/app`

Contains routing, global providers, and application composition. Routes must delegate UI and
behavior to pages and features; they should not accumulate business rules.

### `src/pages`

Contains the entry points for each URL. A page composes features, but does not itself implement
HTTP access or maintain shared state.

### `src/features`

Organizes code by administrative capability:

- `auth`: staff access and session control.
- `users`: user listing, filtering, suspension, and reactivation.
- `servers`: server listing, suspension, and administrative deletion.
- `investigations`: user or server cases.
- `metrics`: Discordia-owned business indicators and administrative exports obtained through the
  gateway.

When starting a feature, create only the necessary subfolders, for example:

```text
features/users/
├── api/
├── components/
├── hooks/
├── schemas/
└── types.ts
```

### `src/components/ui`

Generic UI components with no rules tied to a specific feature. A piece used by only one module
should start within that module.

### `src/lib`

Shared infrastructure:

- `api`: HTTP client, common errors, and future contracts generated from OpenAPI.
- `auth`: administrative session persistence and renewal.
- `config`: public configuration reading and validation.

## Authentication and authorization

Hiding a route in React does not provide security. The gateway and services must validate the
administrative identity and permissions for every operation. The frontend only reflects those
permissions to guide the interface.

The session mechanism is not defined in this initial setup because it depends on the contracts of
`discordia-users` and `discordia-gateway`.

## Metrics and observability

Discordia-owned business indicators reach the backoffice through the gateway. Operational logs,
metrics, and traces remain in Datadog. The backoffice may link to or embed an approved read-only
Datadog dashboard, but it must not call Datadog APIs directly or contain Datadog credentials.

## Dependencies

The foundation keeps a minimal set: React, React Router, and development tools. New libraries for
forms, state, data, charts, or animation will be added when there is a concrete use case and a
justification in the pull request.

## Previous reference

The Bazaar backoffice was used to guide the separation between `app`, `features`, `pages`, `lib`,
and styles. Its domains, HTTP contracts, mocked data, visual assets, and deployment configuration
were not copied.
