#!/bin/bash
# Run the same checks locally and in CI against a provisioned isolated database.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

uv lock --check
uv sync --locked --all-groups
uv run --locked ruff check .
uv run --locked ruff format --check .
# Fixtures migrate the isolated database; integration tests verify drift and grants.
RUN_POSTGRES_INTEGRATION_TESTS=1 SKIP_POSTGRES_SCHEMA_RESET=0 \
  uv run --locked pytest -W default --cov=app --cov-report=term-missing

validation_image="${VALIDATION_IMAGE:-discordia-servers:ci}"
docker build --tag "$validation_image" .
test "$(docker image inspect --format '{{.Config.User}}' "$validation_image")" = "app"
docker run --rm --entrypoint sh "$validation_image" \
  -c '! command -v pytest >/dev/null && ! command -v ruff >/dev/null'
