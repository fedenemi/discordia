# Custom emojis v1

Servers owns each community's custom emoji catalog. Clients reach it through the
Gateway's existing `/api/v1/servers` route; Communications uses the internal
decision. Message text and reactions remain owned by Communications.

## Public API

| Request | Authority | Success |
| --- | --- | --- |
| `GET /api/v1/servers/{server_id}/emojis` | current member | `200` catalog |
| `POST /api/v1/servers/{server_id}/emojis` | owner, `administrator` or `manage_emojis` | `201` emoji |
| `DELETE /api/v1/servers/{server_id}/emojis/{emoji_id}` | owner, `administrator` or `manage_emojis` | `204` |

```json
{
  "server_id": "<uuid>",
  "capacity": 50,
  "can_manage": true,
  "emojis": [
    {"id": "<uuid>", "name": "party_cat", "image_url": "https://...", "created_at": "2026-11-12T12:00:00Z"}
  ]
}
```

`can_manage` is a presentation hint; every mutation rechecks authority under the
server fence. The catalog is sorted by name and all responses are `no-store`.

Uploads are `multipart/form-data` with exactly `name` (`^[A-Za-z0-9_]{2,32}$`)
and `image` (`image/png`, `image/webp` or `image/gif`, at most 5 MiB, decoded and
matched against its declared type). Safe `detail` values:

| Status | Detail |
| --- | --- |
| 403 | `Missing required permission` |
| 404 | `Server not found` / `Custom emoji not found` |
| 409 | `Custom emoji capacity reached` / `Custom emoji name already exists` |
| 415 | `Expected a multipart emoji upload` |
| 422 | `Invalid custom emoji name` / `Unsupported custom emoji image format` / `Custom emoji image is too large` / `Invalid custom emoji image` / `Invalid custom emoji request` |
| 502 / 503 | `Custom emoji upload failed` / `Custom emoji uploads are unavailable` |

Every 403/409/415/422 rejection happens before any upload, so no file is stored.
Names are unique among current emojis only; a deleted name can be reused.

## Internal decision

`POST /internal/v1/custom-emoji-decisions` uses the shared internal service
credential. The body is `{"server_id": "<uuid>", "emoji_id": "<uuid>"}`.
It returns `200 {"allowed": true, "emoji_id": "<uuid>", "name": "party_cat"}`
when the emoji currently belongs to that active server, otherwise
`404 {"allowed": false}`. It authorizes nothing about the actor; Communications
must first obtain its `add_reactions` channel decision. The answer is a
snapshot, not a lease.

## Usage and deletion

Messages embed `<:name:id>` as plain text; clients render the image when the ID
is in the current catalog and `:name:` otherwise. Deleting an emoji removes it
from the catalog and from future reactions without changing stored messages or
reactions. The stored image object is retained.

## Rollout

Migration `0019_custom_emojis` widens the role-permission check with
`manage_emojis` and creates `custom_emojis` (runtime role: `SELECT, INSERT,
DELETE`). Readiness requires the new revision and objects. Downgrade refuses
while any emoji exists or any role still holds `manage_emojis`. No environment
variable or dependency is added. Deploy Servers before Communications enables
custom reactions and before App shows the management UI.
