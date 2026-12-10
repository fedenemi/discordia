# Forbidden words contract v1

Servers owns each community's forbidden words. Current owners, administrators, and members with `manage_messages`
can read and replace the list through Gateway with `GET` and `PUT` at
`/api/v1/servers/{server_id}/forbidden-words`. The response contains `server_id`,
`words`, and `forbidden_words_version`, a positive decimal string. A replacement
body contains `words` and the previously read `forbidden_words_version`. A stale
revision returns 409; read again before retrying. A replacement with the same
normalized words keeps the current revision. An empty list clears the filter.

Requests accept at most 500 words, each at most 128 input and 64 normalized
characters. Servers strips outer spaces, normalizes Unicode NFC, case-folds,
normalizes NFC again and removes duplicates. A word consists of Unicode letters,
numbers and combining marks and cannot start with a combining mark. Controls,
phrases and punctuation are rejected. Accents remain significant; `SOL` and `sol`
are equivalent but `solución` is different. Responses are sorted by Unicode code
point and carry `Cache-Control: no-store`.

Approved services read the same representation from
`GET /internal/v1/servers/{server_id}/forbidden-words`, using the existing service
credential. The endpoint is outside Gateway routing and returns 404 for inactive
or missing servers. It reads a committed snapshot without caching. Communications
owns matching and must obtain current configuration before applying it; this read
is not a lease against a later edit.

Migration `0015_forbidden_words` follows `0014_merge_channel_overrides`. The
integrated head `0016_merge_reports_words` preserves it beside the independent
moderation-report history. Drain old Servers instances before applying the migrations
because readiness requires that exact merged revision. Existing servers start with an
empty list and revision 1. Rollback refuses any retained word or advanced revision;
prefer forward repair after use.
The server deletion transaction deletes the list. No new environment variable or
runtime dependency is required.

Navigation exposes `can_manage_forbidden_words` as a presentation hint using the
same server-wide authority. Servers rechecks authority on each list request.
