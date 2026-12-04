# Web product coverage

What the rebuilt Web client (DIS-395) covers, by feature area, and what is
knowingly not built. "Not built" items are decisions or gaps, not defects.

## Covered

### Access (`features/auth`)

- Login with email and password, with a second step for a 2FA code.
- Registration with inline validation and a readiness bar.
- Password recovery request and the reset form opened from the emailed link.
- On an Android browser, the reset form, the sign-in screen with a pending
  invitation and the join dialog offer "Abrir en la app de Android", which
  passes the proof to the installed app through `discordia://`. The page never
  opens the app by itself.
- Google sign-in, including the step that asks for the existing password to link
  an account. Hidden when `VITE_GOOGLE_CLIENT_ID` is empty.
- Session restore on reload, scheduled refresh and logout.

### Servers and channels (`features/servers`, `shell`)

- Server rail with unread and mention markers; create a server; join by
  invitation link or token; leave a server.
- Channel list by category: collapse, unread/mention/muted markers, voice
  participants under voice channels.
- Create text and voice channels and categories; edit (name and topic) and
  delete channels; reorder channels by drag-and-drop or menu actions; move a channel to another
  category.
- Per-server and per-channel notification preferences from the context menus.
- Mark a channel, a server or everything as read.
- Quick switcher over servers and the open server's channels.
- Live reaction to lost access, deletion and suspension of the open server.

### Channel messages (`features/messages`)

- History with older-page loading, live delivery and reconnect recovery.
- Send, edit and delete own messages; delete others' with the moderation grant.
- Unicode and custom-emoji reactions.
- Mentions with a picker (members, roles, everyone where permitted).
- Image and PDF attachments by picker, paste or drop.
- Forbidden-word rejection shown at the composer.
- Read-only channels and active mutes keep the history readable and disable the
  composer, which shows the reason (and the time a mute ends) as its prompt.
- Read progress and the "new messages" divider.
- Server-wide message search in the right panel.
- "Personas del canal" in the same right panel: who can see the selected text
  channel, with avatar and live presence, grouped by connection state when
  presence is known; a person opens their profile card. The list comes from the
  mention selector (the only people listing an ordinary member may read), so it
  has no roles, and its header button is hidden where that selector refuses the
  caller (a channel they cannot write in, or while muted). The open/closed
  choice is remembered per browser.
- Reporting a message.

### People, direct messages and account (`features/social`)

- Direct-message list and conversation; a conversation starts from a profile.
- Public profile card from a message author or a DM header: description,
  presence, servers in common, block/unblock, start a DM.
- Presence dots and the own activity preference.
- Account settings: profile, activity, security (2FA set-up with a locally
  rendered QR, recovery codes, disable), blocked users. The profile tab opens
  as a read-only summary (photo, name, activity status, custom status,
  description, "Miembro desde") with "Editar perfil"; the form edits name,
  custom status, description and avatar, and a confirmed save returns to the
  summary with a "Perfil guardado." toast.
- Notification centre: recent mentions and direct messages; a row opens its
  channel or conversation.

### Voice and calls (`features/voice`)

- Join and leave a voice channel; one room per device.
- Microphone mute, deafen, speaking rings, listener mode when the microphone is
  refused.
- A dock strip that keeps the room controls visible while browsing elsewhere.
- Private audio calls from a direct conversation: ring, accept, reject, cancel,
  hang up; the call layer sits above every other surface.
- Camera and screen sharing in a connected private call. The toggles sit in the
  call bar; a video area opens under it only while some video is visible (the
  other person's screen or camera large, the rest as thumbnails, own camera
  mirrored). Video never renegotiates the call: both lanes are reserved at the
  start and a track is swapped in. Against a client that answers without video
  the toggles stay hidden.
- Camera and screen sharing in a voice channel, with the same toggles next to
  the room controls. The room is a mesh, so one capture is sent to every
  participant and a late joiner receives what is already on. Shared screens come
  first and the first tile is the large one. Members who can only listen, and
  anyone who joined without a microphone (no peer connections), get no video.

### Server administration (`features/admin`)

Sections are offered according to the permissions Servers reports
(`sections.ts`):

- General: name, description, icon, banner with a cropper.
- Invitaciones: create, list, revoke.
- Emojis and Palabras prohibidas.
- Métricas with 7, 30 and 90-day presets.
- Transferir propiedad: the proposal is confirmed in a second step, and the
  proposer sees the pending request there. The member who is offered a server
  sees a banner above the workspace, on any screen, with Aceptar and Rechazar.
- Eliminar servidor: name confirmation and outcome recovery.
- Roles: create, permissions, order, delete, members of a role.
- Miembros: assign roles, kick, ban, mute.
- Moderación: bans, mutes and reports.
- Registro de auditoría.
- Channel permissions (per-role allow/deny/inherit) from the channel menu
  ("Permisos del canal"), not from the settings frame.

### Platform status (`features/status`)

A banner appears only while the platform reports an incident. It polls while the
tab is visible.

## Knowingly not built

Client decisions:

- A server roster with roles for every member. Servers reserves the roster for
  owners, administrators and moderators (it stays in Configuración → Miembros);
  the right panel lists only who can see the current channel.
- Jumping to a search result. A result opens its channel at the newest message.
- An author filter in search.
- A ringtone for incoming calls in an open window; the call is visual only there.
- Push notifications. They are Android-only: Web has no service worker, no
  browser permission prompt, no push switch in account settings and no
  background ringing, so a call rings on Web only while a window is open.
- Adding members from the role view. Members are removed there and added from
  the Members section.
- Listing mutes for members that are not loaded.
- A shared source for permission labels: they are written in
  `features/admin/sections/people/labels.ts` and separately on Android.
- TURN relay. Only public STUN is configured.
- Sending attachments from the Web direct-message composer. Received
  attachments are shown.

Limits that come from the backend contract:

- Categories cannot be renamed or deleted.
- "Mark everything as read" is account-wide.
- Direct messages have no reactions, mentions or search, and no timestamps are
  shown.
- A call can start only from a conversation that already has an id (at least one
  exchanged message).
- A proposed ownership transfer cannot be cancelled by the proposer.
- Servers has no read of the ownership offers addressed to a user. The banner
  asks each listed server for its pending request at sign-in and after a
  reconnection; an offer for a server on a page of the list that was never
  loaded appears only when its live event arrives.
- No friends list, typing indicators, pins, replies or threads, embeds, read
  receipts, group DMs, server discovery, invitation preview, role or category
  rename endpoint, or avatar removal.

Session and environment:

- After a reload the dock shows the display name without the email.
- The reset link opens `/password-recovery`; the fragment is erased but the path
  stays in the address bar.
- The pending server-deletion locator is kept in `localStorage`
  (`discordia.serverDeletions`).
- 2FA answers `503` on a stack where the feature is off; its section shows
  "unavailable, retry".

## Verification status

- `npm run validate` passed at the end of phase 6 of DIS-395.
- Flows checked by hand against the local Docker stack: register, login,
  restore, logout, password reset, server and channel creation, reorder, mute,
  send/edit/react/search, read progress, voice join and leave as a listener,
  loading of every settings section, role and invitation creation.
- Checked between two Chrome instances with synthetic devices: voice and
  private-call audio, camera and screen sharing in a private call and in a
  voice channel, including a participant who joins while a camera is on.
- Not checked: video in a voice channel with three or more participants (only
  unit-tested).
- Checked on the local stack: Google sign-in with a real client id opens a
  session.
- Not checked: a two-browser voice or call with real audio, linking Google to
  an existing password account, the production Docker image.
