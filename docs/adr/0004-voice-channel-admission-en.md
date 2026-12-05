> English translation of [`0004-voice-channel-admission.md`](0004-voice-channel-admission.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0004: Authorize admission to voice channels in Servers

## Context

A valid session identifies a user but does not grant access to every channel.
Servers owns channels, membership, and roles. Communications needs a current
decision before admitting the user to a voice room.

## Decision

Reuse `POST /internal/v1/channel-access-decisions` with
`permission: "connect_voice"` and the existing service credential.

- The user must be a current member, and the channel must be `voice`.
- An ordinary member needs both `view_channels` and `connect_voice`, possibly
  through different roles. Knowing a hidden channel's ID does not grant entry.
- Owners and administrators bypass those explicit grants, but cannot enter a
  text channel as voice. `speak` is separate: admission does not decide whether
  the user can transmit audio.
- Servers derives the server from the channel. If the request includes
  `server_id`, it must match. One query reads membership, roles, channel, and
  access version.
- Success keeps the existing response fields with `text_channel: false`.
  Missing and unauthorized resources return `404 {"allowed": false}`.
  `Cache-Control: no-store` prevents reuse of stale decisions.

## Alternatives and cost

Copying permissions into Communications could leave them stale. RabbitMQ cannot
provide the immediate decision required at admission. The HTTP call adds a wait;
if it fails, Communications must deny admission.

`access_version` describes the state read by the query, not a permanent pass.
A later change can remove access. This read-only decision neither reserves a
grant nor ejects a participant; Communications owns the room lifecycle.

No tables, credentials, or environment variables change. The contract is
additive: deploy Servers first. An older Servers version rejects `connect_voice`,
and the consumer must treat that failure as denial.

Communications owns joining, presence, and signaling. This contract provides
only the prior authorization decision.

## Consequences

- Voice admission uses the same Servers-owned decision as other channel access,
  so permissions are never copied into Communications.
- Every admission waits for an HTTP call; when that call fails, Communications
  denies admission.
- A successful decision is a snapshot, not a lease. A later permission change
  does not eject a participant who already joined; the room lifecycle stays
  with Communications.
- Admission does not decide `speak`; transmitting audio is a separate check.
- Servers must be deployed before consumers rely on `connect_voice`, because an
  older Servers rejects it and that failure is treated as denial.
