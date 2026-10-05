# ADR 0009: Authenticated profile name lookup

- Status: Accepted
- Date: 2026-10-03

## Decision

Any user with a currently valid session may resolve explicit user IDs to current
display names, even without a shared channel. Gateway validates the session;
Users returns only `user_id` and `name`. Communications and Servers separately
authorize voice presence using `view_channels`.

`POST /api/v1/users/profile-names` accepts 1–50 IDs before deduplication, returns
known names once in requested order, and omits unknown IDs. A single bounded
profile query avoids one request/query per participant. Responses use `no-store`;
names remain owned by Users and are never copied into a presence projection.

## Alternative and consequence

Restricting names to shared channels would require a new authorization contract
with Servers. That restriction is not selected: names are visible to authenticated
accounts, while email and other profile fields remain private to this operation.
The batch limit bounds each query, not repeated lookups or proof of participation.
There is no name search. Display names are mutable and need not be unique; clients
join results by `user_id`, never by name, session ID or temporary participant ID.

HTTP supplies the immediate result. RabbitMQ continues to coordinate transient
presence across Communications instances; it has no role in this profile read.
