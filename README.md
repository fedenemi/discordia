# discordia-gateway

Kong is the public HTTP and WebSocket entry point for Discordia. The gateway
runs in DB-less mode and loads its complete routing policy from
`config/kong.yaml`.

## Responsibilities

- Route versioned public paths to the owning backend service.
- Preserve WebSocket upgrades for Messaging.
- Apply CORS, correlation IDs, security headers, and baseline rate limiting.
- Validate session tokens after the authentication contract is approved.

Business authorization remains in the backend that owns the resource. See
`docs/architecture.md` for the boundary in more detail.

## Requirements

- Docker with the Compose plugin.
- The sibling `discordia-infra` repository for the complete local environment.

## Validate

Build the pinned Kong image and parse the declarative configuration:

```bash
docker build --tag discordia-gateway:local .
docker run --rm --entrypoint kong discordia-gateway:local \
  config parse /etc/kong/kong.yaml
```

## Run

Use the central Compose project so Kong can resolve the backend and Redis
service names:

```bash
cd ../discordia-infra
docker compose build gateway
docker compose up -d redis gateway
```

The proxy is available at `http://127.0.0.1:18006`. Its health probes are:

- `http://127.0.0.1:18006/livez`
- `http://127.0.0.1:18006/readyz`

The Admin API is disabled. The status listener is internal to the container.

## Stop

```bash
cd ../discordia-infra
docker compose down
```

This command does not delete named volumes.

