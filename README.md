# discordia-communications

Owns durable messaging, real-time client connections, and voice-session
signaling. MongoDB stores message data; audio, video, and screen media travel
directly between clients through WebRTC.

`discordia-servers` remains the source of truth for channels, membership, and
permissions. Communications must authorize a connection before admitting a
client or forwarding voice signaling.

## Requirements

- Python 3.13
- `uv` 0.12.5 or compatible
- MongoDB 8.0

## Setup

```bash
cp .env.example .env
uv sync --locked --all-groups
```

The application uses the runtime MongoDB identity configured through
`MONGODB_USER` and `MONGODB_PASSWORD`. Data migrations use the separate
`MONGODB_MIGRATION_USER` and `MONGODB_MIGRATION_PASSWORD` identity. The example
targets the database port published by `discordia-infra`; Compose injects the
internal database address.

## Data migrations

Apply versioned MongoDB migrations before starting the service:

```bash
uv run python -m app.db.migrations
```

Migration modules belong in `app/db/migrations/versions`. Index creation and
data transformations must be idempotent and versioned with the code that needs
them. Run one migration process at a time. There are currently no business
collections or indexes to apply.

## Run

```bash
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000
```

| Endpoint | Local process | Docker Compose |
| --- | --- | --- |
| Liveness | `http://127.0.0.1:8000/livez` | `http://127.0.0.1:18003/livez` |
| Readiness | `http://127.0.0.1:8000/readyz` | `http://127.0.0.1:18003/readyz` |
| OpenAPI | `http://127.0.0.1:8000/docs` | `http://127.0.0.1:18003/docs` |
| Realtime transport | `ws://127.0.0.1:8000/ws` | `ws://127.0.0.1:18003/ws` |

The WebSocket route currently implements only a connection handshake. Message
commands, authentication, authorization, reconnection recovery, pub/sub, and
WebRTC signaling are outside the initialization scope.

See `docs/architecture.md` and `docs/adr/0001-peer-to-peer-webrtc.md` before
adding real-time behavior.

## Tests

```bash
uv run ruff check .
uv run ruff format --check .
uv run pytest --cov=app --cov-report=term-missing
```

Run the MongoDB integration test after starting the isolated test database from
`discordia-infra/compose.test.yaml`:

```bash
RUN_MONGODB_INTEGRATION_TESTS=1 uv run pytest tests/integration
```
