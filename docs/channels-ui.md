# Channel creation UI handoff

DIS-122 and DIS-123 add Web and Mobile channel creation on top of the
authenticated server detail delivered by DIS-119 and DIS-120. Shared code owns
the screen-facing input, validation, duplicate-submit protection, mock behavior
and Gateway transport; each client owns its form, feedback and refreshed
presentation.

## Reviewed contract

The implementation follows the merged DIS-121 Servers contract:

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

## Category organization

DIS-222 lets channel administrators create categories and place an existing
channel in one of them. The shared client model keeps the categories and the
channel placement returned by Servers; Web and Mobile only present that model
and send requests through Gateway.

- Server navigation supplies the categories in their Servers-defined order. A
  channel carries its `category_id` and an observed `version`.
- **General** is a synthetic first group, not a persisted category. A missing or
  `null` `category_id` places a channel there. Server creation remains compatible
  with responses that omit `categories`, but server navigation requires the
  complete category list and rejects channels that reference an unknown category.
  This prevents incomplete navigation from silently hiding channels.
- `POST /api/v1/servers/{server_id}/categories` creates a category. The client
  validates a non-empty name of at most 100 Unicode code points before sending
  it, prevents a duplicate submission, and retains the entered text when a
  safe remote error is returned.
- `PATCH /api/v1/servers/{server_id}/channels/{channel_id}` moves a channel by
  sending `category_id` and the version currently shown in navigation. Sending
  `category_id: null` returns the channel to General.
- A failed move, including a version conflict, leaves the currently displayed
  grouping in place and does not retry automatically. The person must refresh
  the server navigation before choosing another placement.

The existing `can_delete_channels` navigation capability controls whether each
client shows category creation and placement controls. It is a presentation
hint only: Servers remains responsible for authorizing both mutations, so a
stale or forged client cannot grant that permission.

## Web behavior

- Channel creation starts from an available server detail.
- The form supports text and voice metadata, optional topic, cancel, loading,
  validation and safe remote errors.
- A successful request closes the form, announces the created channel and
  reloads server navigation so the new channel appears in its group.
- The screen renders General first, then every category in the order supplied
  by Servers. Administrators can create a category and choose a channel's
  placement from the inline selector; other members do not see those controls.
- Text messaging and voice calls are separate issues.

## Mobile behavior

- Channel creation starts from an available server detail.
- The native form supports text and voice metadata, optional topic, cancel,
  loading, validation and safe remote errors.
- A successful request closes the form, announces the created channel and
  reloads server navigation so the new channel appears in its group.
- The native screen renders General first, then every category in the order
  supplied by Servers. Administrators can create a category and open an
  accessible placement panel for each channel, including the option to return
  it to General; other members do not see those controls.
- Physical Android acceptance uses a Gateway address reachable from the phone;
  a bundle export alone is not native runtime evidence.

## Category verification boundary

Automated adapter and presentation coverage exercises ordering, category
creation, moving into a category, returning to General, permission-hidden
controls, conflicts, and malformed navigation. Integrated acceptance also
requires the DIS-221 Servers category contract through Gateway, persistence
after reload, and a physical Android run; automated checks or bundle exports do
not establish those runtime results.

## Channel creation integrated verification — 2026-09-20

Shared contract, mock, Gateway adapter, hook and Web UI tests cover success,
invalid input, duplicate submission, duplicate names, transport errors and list
refresh. The local stack was rebuilt from the current Servers `dev` branch and
verified through the production Web composition root: login returned `201`,
server creation returned `201`, channel creation returned `201`, reopening the
server returned `200`, and the created text channel appeared exactly once in the
refreshed navigation list. The same HTTP flow was also checked independently
through the Gateway before the browser journey. Mobile uses that same shared
Gateway adapter and contract. Physical Android acceptance then confirmed that an
authenticated user could open a server, create a channel and see the successful
result through the integrated local stack.

## Channel editing UI handoff (DIS-220)

DIS-220 adds Web and Mobile channel editing on top of the Servers PATCH contract
delivered in DIS-219. Shared code owns the input types, normalization, optimistic
concurrency token, mock behavior, and Gateway transport; each client owns its form,
accessibility attributes, validation feedback, and refreshed presentation.

### Reviewed contract

The implementation follows the merged DIS-219 Servers contract:

- `PATCH /api/v1/servers/{server_id}/channels/{channel_id}` through the Gateway;
- `name`: optional, normalized to lowercase, at most 100 Unicode code points;
- `topic`: optional, at most 1024 Unicode code points;
- `version`: required integer for optimistic concurrency control;
- successful update returns `200` with the updated channel detail including the new version;
- missing server or channel returns `404`;
- missing `manage_channels`, `administrator`, or ownership permission returns `403`;
- name collision within scope or stale version conflict returns `409`;
- invalid input returns `422`.

### Web and Mobile behavior

- Editing starts from an existing channel in the server navigation when the member has
  channel management permissions (`canDeleteChannels`).
- The form pre-fills the current channel name and topic.
- Client validation enforces non-empty names, character length limits, and prevents
  submitting without changes (no-op guard).
- Submitting sends the channel's current `version`. If another member edited the channel
  concurrently, the `409` conflict response informs the user: _"El canal fue modificado por otra persona. Actualizá y volvé a intentar."_
- A successful update closes the form, announces success, and refreshes server navigation.
