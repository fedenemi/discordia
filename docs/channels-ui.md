# Channel creation UI handoff

DIS-122 adds Web channel creation on top of the authenticated server detail
delivered by DIS-119. Shared code owns the screen-facing input, validation,
duplicate-submit protection, mock behavior and Gateway transport; Web owns the
form, feedback and refreshed presentation.

## Reviewed contract

The implementation follows the in-review DIS-121 Servers contract:

- `POST /api/v1/servers/{server_id}/channels` through the Gateway;
- `name`: required, normalized to lowercase, at most 100 Unicode code points;
- `kind`: `text` or `voice`;
- `topic`: optional, at most 1024 Unicode code points;
- `category_id`: optional and sent as `null` by the current Web UI;
- successful creation returns `201` with channel detail;
- missing or inaccessible server/category returns `404`, duplicate name returns
  `409`, and invalid input returns `422`.

Clients send only the active bearer token. They never call Servers directly or
provide the reserved Gateway identity header.

## Web behavior

- Channel creation starts from an available server detail.
- The form supports text and voice metadata, optional topic, cancel, loading,
  validation and safe remote errors.
- A successful request closes the form, announces the created channel and
  reloads server navigation so the new channel appears in its group.
- Category management, text messaging and voice calls are separate issues.

## Verification boundary — 2026-09-18

Shared contract, mock, Gateway adapter, hook and Web UI tests cover success,
invalid input, duplicate submission, duplicate names, transport errors and list
refresh. Live `Web → Gateway → Servers → PostgreSQL` evidence remains pending
until DIS-121 is merged and available in the local Infra stack. Do not move
DIS-122 to Done based only on fixture or client tests.
