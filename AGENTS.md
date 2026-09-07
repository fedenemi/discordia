# Discordia Infra rules

Follow the shared policies selected by the workspace-level instructions. This
file contains only rules specific to `discordia-infra`.

## Repository boundary

`discordia-infra` owns local Compose wiring, bootstrap scripts, shared agent and
engineering policy, and operational documentation. It does not own business
logic or the production deployment definition.

Never delete or recreate persistent volumes without explicit authorization.
Keep runtime, migration, and administrator database identities separate, keep
local secrets in ignored files, and use only safe placeholders in examples.

After changing Compose or bootstrap behavior, validate the affected development
and integration-test configurations and exercise the relevant health or
bootstrap path.

Use these non-mutating configuration checks:

```bash
docker compose --env-file .env.example -f compose.yaml config --quiet
docker compose --env-file .env.test.example -f compose.test.yaml config --quiet
```
