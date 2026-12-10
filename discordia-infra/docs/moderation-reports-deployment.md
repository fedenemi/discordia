# Moderation-report deployment

DIS-373 connects the DIS-370 Servers report owner to the DIS-371
Communications metadata decision. It adds no new public route and no new secret.
Clients continue to use Gateway; only Servers receives the private provider URL
and the existing internal service credential.

```mermaid
flowchart LR
  client["Web / Android"] -->|Public report requests| gateway["Gateway"]
  gateway -->|Trusted user identity| servers["Servers"]
  servers -->|Exact metadata-only decision| communications["Communications"]
  servers --> postgres[("PostgreSQL reports")]
  communications --> mongo[("MongoDB messages")]
```

## Configuration boundary

| Infra setting | Runtime owner | Runtime name | Local value |
| --- | --- | --- | --- |
| `SERVERS_COMMUNICATIONS_BASE_URL` | Servers only | `COMMUNICATIONS_BASE_URL` | `http://communications:8000` |
| `SERVERS_COMMUNICATIONS_TIMEOUT_SECONDS` | Servers only | `COMMUNICATIONS_TIMEOUT_SECONDS` | `2` |
| `INTERNAL_SERVICE_AUTH_HEADER` | Existing service runtimes | `INTERNAL_SERVICE_AUTH_HEADER` | Existing shared header name |
| `INTERNAL_SERVICE_CREDENTIAL` | Existing trusted service runtimes | `INTERNAL_SERVICE_CREDENTIAL` | Existing runtime-only secret |

The Servers migration job receives only database migration credentials. It does
not receive the Communications URL or internal credential. Gateway needs its
existing backend credential to forward trusted identity, but Web, Android and
their build arguments receive neither the provider URL nor any internal secret.

If `COMMUNICATIONS_BASE_URL` is missing, invalid, unavailable or returns an
invalid response, Servers rejects new message reports with a neutral provider
failure and commits no partial report. User reports, moderator listing and review
continue because Servers can validate and own those operations independently.

## Compatible revisions

The integration was verified against these contract revisions:

| Repository | Issue | Compatible revision |
| --- | --- | --- |
| `discordia-servers` | DIS-370 | `5059dfcf099789c46aa453a08ea23a3cd7002824` |
| `discordia-communications` | DIS-371 | `7723e516211a92460d71ef2d57c21304cc36d7ea` |
| `discordia-app` | DIS-372 integration branch | `3a08aa844546203c60738a18423b570b3cccb4c2` |

Gateway requires no report-specific route or policy: its existing authenticated
Servers prefix forwards the public contract. Users requires no report-specific
change. Record the exact deployed Gateway and Users revisions in the release
ledger alongside the three contract revisions above.

## Rollout order

1. Deploy Communications DIS-371 and verify
   `POST /internal/v1/message-report-target-decisions` using the existing
   service credential. Its response must remain metadata-only.
2. Back up Servers PostgreSQL, then run the integrated Servers migration head
   `0016_merge_reports_words`. It includes additive migration
   `0015_moderation_reports`.
3. Configure the Servers runtime with the private Communications URL, timeout,
   internal header and credential. Start Servers only after the migration job
   succeeds and Communications is healthy.
4. Through Gateway, verify user reports, message reports, concurrent duplicate
   rejection, unauthorized moderator access, listing and resolution.
5. Restart Servers, PostgreSQL, Communications and MongoDB and confirm retained
   reports and message metadata still work.
6. Deploy or enable DIS-372 Web and Android only after the real-service checks
   pass. The clients never receive the internal URL or credential.

Compose expresses the critical startup fence as:

```text
communications migration -> communications healthy
servers migration -------------------------------> servers healthy
communications healthy --------------------------> servers healthy
```

## Verification

Validate both maintained Compose models and the isolation rules:

```bash
docker compose --env-file .env.example -f compose.yaml config --quiet
docker compose --env-file .env.test.example -f compose.test.yaml config --quiet
bash scripts/assert-moderation-reports-compose-contract.sh .env.example compose.yaml
bash scripts/assert-moderation-reports-compose-contract.sh .env.test.example compose.test.yaml
```

Run the disposable real-service acceptance flow with compatible checkouts:

```bash
bash scripts/assert-moderation-reports-deployment.sh \
  .env.test.example compose.test.yaml \
  ../discordia-users ../discordia-gateway \
  ../discordia-servers ../discordia-communications
```

The runner owns a random Compose project, signing key, MongoDB keyfile and three
named database volumes. It proves:

- Communications becomes healthy before report-enabled Servers starts;
- migration `0016_merge_reports_words` is applied before Servers receives traffic;
- user and exact server-message reports pass through Gateway;
- exact retries recover one committed report and different concurrent commands
  produce one pending row plus one stable duplicate response;
- an ordinary member cannot read the moderator inbox;
- provider unavailability blocks message reports while a user report still commits;
- recovery restores message reporting without an automatic client replay;
- reports survive database and service restarts;
- authorized review and dismissal work;
- terminal server deletion removes the server-scoped rows; and
- report reasons, message content, passwords and session credentials do not enter
  captured service logs.

The runner removes only its randomly named project and volumes. It never addresses
the normal development project or its data.

## Rollback

Roll back in the reverse exposure order:

1. Disable or roll back the DIS-372 UI so clients stop initiating new operations.
2. Keep compatible Servers and Communications running while in-flight requests
   finish. Do not reinterpret uncertain client results as success.
3. If Communications must be rolled back first, new message reports fail closed;
   user reports and moderator review remain available in Servers.
4. Roll back Servers code only to a revision that tolerates the additive schema.
   Preserve all committed report rows and the `moderation_reports` table.

Do not downgrade `0015_moderation_reports` after any report has been committed.
The migration itself refuses that destructive downgrade. Use forward repair for
schema or contract problems, retain stable report evidence, and restore compatible
Communications and Servers revisions before re-enabling the client interaction.
