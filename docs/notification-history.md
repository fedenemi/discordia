# Web and Android notification history

The independent **Notificaciones** rail destination shows recent mentions and received direct
messages, newest first. **Actualizar** starts again at the newest window; **Ver más antiguas**
replaces the current window rather than retaining an unbounded list. A row opens the existing
channel or DM owner. Opening the center does not mark anything read, change alert preferences,
request OS permissions or send a message.

The [canonical history contract](../../discordia-infra/docs/contracts/notification-history-v1.md)
owns the 30-day window and wire examples. Shared reads two existing Gateway owner prefixes:
Notifications mention metadata and Communications received private metadata. Private message text,
retry digests and attempt IDs are absent. DM navigation selects the author in the existing session
owner and uses the ordinary direct destination; private IDs are not placed in URLs. Mention
navigation uses the maintained server/channel routes, including their current retirement checks.

## Source coverage and presentation

Notifications' new ledger receives canonical mention facts after compatible intake is deployed.
Coalesced pending high-waters cannot reconstruct older per-message audiences; no invented
retrospective backfill is shown. Communications can read existing retained recent DM facts.
Creation metadata can remain after message edits/deletion; opening the conversation exposes its
current authorized state or tombstone. There is no message preview or new content cache.

An explicit empty message appears only after both sources are exhausted without visible rows.
An unavailable source is an error with retry. A filtered mention page may be empty with a cursor;
the center preserves continuation instead of falsely claiming no activity. A terminal empty
continuation keeps the preceding nonempty window visible. Background cancellation is unconfirmed,
so it also cannot establish an empty result.

Shared's `notificationHistory.ts` parses canonical IDs, exact signed-64-bit sequence strings,
UTC timestamps, page bounds/order, distinct IDs and cursor progression. It normalizes fractional
time before comparing PostgreSQL microseconds with MongoDB milliseconds. The merger refills an
exhausted source before consuming an older head from another source; each action allows at most
three reads per source and returns at most 25 rows. Source buffers remain finite.

## Web origins and new-entry indicator

Web enriches the current window with existing authorized Servers navigation reads
and a batched Users profile-name read. Mention rows show server and channel names;
received DM rows show the author's display name. Missing or denied metadata uses
an unavailable label, never fabricated names. Page/login replacement aborts reads
and prevents old labels from rendering; opening a row still reauthorizes access.

The Web rail's blue dot means entries newer than the last successful center view,
not unread channel messages. Opening the visible center advances a browser-login
watermark containing only creation position and same-time entry IDs. Older pages
cannot move it backwards. Session storage retains it across reloads for the same
login, with an in-memory fallback when storage is unavailable; accounts/logins do
not share it. No channel read-progress command is sent. The center and rail refresh
bounded history while visible every 15 seconds and on foreground return. Refresh
errors cannot establish an empty result or silently clear a confirmed indicator.
Android's history presentation and APK remain unchanged by this Web refinement.

## Login, lifecycle and transport

`useNotificationHistory` owns a per-view, immutable-login state owner. It copies source cursor
state and commits only complete successful reads. A replacement login gets an empty owner
synchronously; old completions cannot render in it. Token renewal keeps the same identity.
Route teardown/backgrounding aborts requests and clears the owned view/cursors; foreground
starts a new refresh. StrictMode cleanup/remount cannot revive an old request. History rows and source labels are never persisted in browser/native storage or logs.
Web separately retains the minimal center-seen watermark described below.

`gatewayNotificationHistory.ts` sends only current in-memory bearer authentication to the
configured Gateway. Complete owner reads have an eight-second bound and 512 KiB body limit,
including native text fallback. Response parsing and completion repeat cancellation/login checks.
Unknown/expired cursor errors can be recovered by refreshing. A stale row is not an access grant:
the existing conversation owner authorizes again.

Web binds document visibility and the existing workspace hash navigation. Android binds AppState,
native Back, current safe-area inset and ordinary Expo home destinations. Controls retain minimum
44px Web and 48dp native targets. Both UIs use the same Shared empty/paging policy and do not own
backend business rules.

## Deployment and verification

App migrations: None. New environment variables: None. New dependencies: None. Existing
`VITE_API_BASE_URL` and `EXPO_PUBLIC_API_BASE_URL` still select Gateway, never a direct backend.
Deploy compatible Notifications V7 and Communications 0013 APIs before exposing clients. Retain
the V7-aware cleanup runtime and recorded schemas during rollback; the owning contract explains
why downgrading lifecycle workers is unsafe.

Run `npm run validate` with the existing Gateway test configuration, the repository's backport-aware
audit gate, and the Web runtime image build. Tests cover source parsing, microsecond order,
filtered/failed pages, finite windows, token renewal/login replacement, foreground cancellation,
both platform states and correct conversation actions. Browser fixtures use synthetic state and
prove presentation only. Real service-to-client acceptance and an installed physical Android device
remain distinct from unit tests, Web builds and Android/iOS exports.
