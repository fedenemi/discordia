> English translation of [`0008-profile-updates-and-avatar-storage.md`](0008-profile-updates-and-avatar-storage.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0008: Partial profile updates and immutable avatar uploads

- Status: Proposed with the reviewed profile implementation
- Issue: DIS-109; local configuration: DIS-105

## Context

People edit their own profile text and avatar image through one request
(`PATCH /api/v1/users/me/profile` in `app/modules/profile/router.py`). Avatar
files live with an external image provider, Cloudinary, which is reached over
the network and cannot take part in a database transaction. Uploaded bytes are
untrusted, so their declared type and size cannot be relied on, and two edits of
the same profile can arrive at the same time. The caller's identity must come
from the Gateway-validated session, and CI and local development must work
without a paid provider account.

## Decision

Users owns profile data and avatar uploads. Clients send multipart PATCH requests
through Gateway using the current session. Gateway strips bearer and spoofed
identity headers, validates current session state, and supplies the confirmed user
ID. The existing Users ingress credential protects that header on public production
backends; a local diagnostic port remains a trusted-network boundary.

Text is validated before provider work. MIME is checked against decoded JPEG,
PNG, or WebP data; byte and pixel bounds control compressed and decoded sizes.
Empty form values retain their meaning: a blank bio clears it, a blank name fails,
and absence leaves the field unchanged. No fields means no write or version bump.

Cloudinary uploads use unique, immutable public IDs and per-request credentials.
Overwrite-in-place was rejected because a later database rollback would still
change the currently displayed avatar, and simultaneous uploads could replace
each other's content independently of the database order. The repository locks
one profile row, changes only supplied fields, increments its version, and returns
a snapshot constructed before releasing the lock. This is serialized partial
writing, not client-side optimistic version matching.

## Failure and resource boundaries

Provider upload precedes the database transaction, so provider failures leave the
profile untouched and no database lock is held during network I/O. Missing profiles
are rejected before uploading and rechecked during persistence. A failed database
commit preserves the previous reference and image, but can leave an unreferenced
new asset. Replaced assets and orphans are retained; safe retention/deletion policy
is deferred and no distributed transaction is claimed.

The synchronous SDK runs in a bounded worker pool with a two-second socket timeout;
cancellation does not release its capacity until that worker finishes. This is a
socket deadline, not an exact end-to-end latency guarantee. There are no implicit
application upload retries. Provider replies must contain an HTTPS delivery URL
for the configured account; exceptions and credential-bearing details do not
reach the caller. Credentials are optional as a complete group, so unrelated Users
capabilities and CI do not depend on a paid external account.

Local Infra Compose can select a small HTTP image origin when Cloudinary
credentials are absent. It implements the same create-only avatar-storage
contract and keeps files in a persistent development volume. Users authenticates
uploads over the Compose network and persists a separate loopback browser URL,
or an exact `CDN_ALLOWED_LAN_IPV4` origin for opted-in local device testing.
Infra discovers that address and refreshes it before startup; Users validates
the exact host and URL shape. The opt-in is forbidden in production.
The local origin deliberately has no image transformation, edge cache, or cleanup
policy, and production configuration rejects it. Complete Cloudinary credentials
select the real provider when both are configured for local development.

## Verification

Tests cover actual image decoding, field presence, trusted identity, safe provider
failures, real SDK multipart HTTP to a local stub, immutable IDs, and PostgreSQL
persistence, failed uploads, disjoint concurrent writes, and per-request snapshots.
Live provider-account verification remains separate from isolated CI. Server icons
and client edit-screen integration are not implemented by this Users capability.

## Alternatives discarded

_Added on 2026-12-04 (requirements audit, WP-14) to complete this record; the decision above is unchanged._

**Recorded** marks an option this record or a linked document already rejects;
the reason is lifted from there. **Comparable** marks a technically comparable
option ruled out by the cited constraint; the repository does not record that it
was evaluated when the decision was made.

- **Recorded — overwriting the avatar in place under a stable public ID.** A
  later database rollback would still change the displayed avatar, and
  simultaneous uploads could replace each other's content independently of the
  database order ("Decision").
- **Recorded — client-side optimistic version matching.** The repository locks
  one profile row and writes only the supplied fields; this is serialized
  partial writing, not version matching.
- **Recorded — uploading inside the database transaction.** The upload comes
  first, so a provider failure leaves the profile untouched and no database lock
  is held during network I/O ("Failure and resource boundaries").
- **Recorded — a distributed transaction or automatic cleanup of replaced and
  orphaned assets.** None is claimed; retention and deletion policy is deferred.
- **Recorded — automatic upload retries.** There are no implicit application
  retries; the SDK call has a two-second socket timeout in a bounded worker pool.
- **Recorded — mandatory provider credentials.** They are optional as a complete
  group so unrelated Users capabilities and CI do not depend on a paid external
  account.
- **Recorded — trusting the declared MIME type.** MIME is checked against the
  decoded JPEG, PNG or WebP data, with byte and pixel bounds.
- **Comparable — direct client-to-provider uploads, with Users storing only the
  returned URL.** The decision validates decoded image data and size bounds
  inside Users before any provider work, uses provider credentials per request
  on the server, and accepts only a delivery URL for the configured account. A
  direct upload would move the bytes past those checks.

## Consequences

- Each edit changes only the supplied fields under one profile-row lock and
  increments the version; a request without fields writes nothing.
- Every new avatar is a new immutable asset. Replaced assets and orphans from
  failed commits accumulate until a retention and deletion policy exists.
- A provider failure leaves the profile untouched and is reported without
  credential details (`502` from `avatar_upload_error_handler` in
  `app/modules/profile/router.py`); there are no automatic retries.
- Upload time is bounded by a two-second socket deadline, not end to end, and a
  cancelled request keeps its worker slot until the SDK call finishes.
- The local Compose image origin has no transformation, edge cache or cleanup,
  and production configuration rejects it; live Cloudinary behavior is verified
  separately from CI.
