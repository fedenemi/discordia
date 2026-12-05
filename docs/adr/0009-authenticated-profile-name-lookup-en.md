> English translation of [`0009-authenticated-profile-name-lookup.md`](0009-authenticated-profile-name-lookup.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0009: Authenticated profile name lookup

- Status: Accepted
- Date: 2026-10-03

## Context

Voice presence identifies people by user and participant IDs; it does not carry
names. Display names, avatar references and custom statuses are owned by Users
and can change at any time. A client showing a roster therefore needs to turn
several user IDs into current profile summaries at once. Users cannot check
shared channel membership without a new authorization contract with Servers.
One request or query per participant would grow with every roster, and the read
must not expose email, descriptions or registration data.

## Decision

Any user with a currently valid session may resolve explicit user IDs to current
display names, even without a shared channel. Gateway validates the session;
Users returns only `user_id`, `name`, nullable `avatar`, and `custom_status`. Custom status and avatar references
share the same authenticated cross-account visibility, explicitly approved even
without shared membership. Descriptions, email and registration data remain excluded. Communications and Servers separately
authorize voice presence using `view_channels`.

`POST /api/v1/users/profile-names` accepts 1–50 IDs before deduplication, returns
known profile summaries once in requested order, and omits unknown IDs. A single bounded
profile query avoids one request/query per participant. Responses use `no-store`;
names, custom statuses and avatar references remain owned by Users and are never copied into a presence projection.

## Alternative and consequence

Restricting names or avatars to shared channels would require a new authorization contract
with Servers. That restriction is not selected: names and avatar references are visible to authenticated
accounts, while email and other profile fields remain private to this operation.
The batch limit bounds each query, not repeated lookups or proof of participation.
There is no name search. Display names are mutable and need not be unique; clients
join results by `user_id`, never by name, session ID or temporary participant ID.

HTTP supplies the immediate result. RabbitMQ continues to coordinate transient
presence across Communications instances; it has no role in this profile read.

## Compatibility and freshness

The route and request bounds are unchanged. `avatar` is additive and nullable;
existing name-only clients ignore it. Deploy Users before clients that use photos.
The projection reads current committed references in one operation-scoped query.
It does not check image-origin availability or promise live profile notifications.
Clients render a user-outline fallback on missing profiles, null URLs or image
failure. Web retains summaries only in its channel/login or observer-attempt scope
and refreshes represented IDs on focus, view re-entry, reconnect and own-profile
save, without polling or rebuilding media. A successful omitted/null result clears
old metadata; transient read failure may retain the last successful snapshot.
Rolling back Users restores name-only responses; new clients treat absent avatar
fields as null. Custom status extends this same visibility and refresh contract as plain text;
it is not an availability indicator. The empty string means absent, and old
backends may omit the additive field. Migration `0007_custom_status` adds one
64-character column with an empty default; no new configuration is introduced.
Apply it and deploy Users before clients. Roll back the application before
removing the column; removing it discards saved statuses.
