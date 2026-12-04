# Android product coverage

What the rebuilt Android client (DIS-395) covers, by feature area, and what is
knowingly not built. "Not built" items are decisions or gaps, not defects.

## Covered

### Access (`features/auth`)

- Login with email and password, with a second step for a 2FA code.
- Registration, password recovery request and reset from the emailed deep link.
- The emailed reset link and invitation links are HTTPS pages: on a phone they
  open the web page, whose "Abrir en la app de Android" link hands the proof to
  the app as `discordia://reset-password#…` or `discordia://invite#…`.
  `app/+native-intent.ts` sends every incoming link to the entry route, which
  reads the proof. There are no verified Android App Links.
- Android Gateway selector on password sign-in and registration: Render or
  localhost by USB, with a remembered choice and isolated saved credentials.
- Google sign-in (hidden when `EXPO_PUBLIC_GOOGLE_CLIENT_ID` is empty).
- Device PIN: enrol, sign in with the PIN, forget the local link.
- Session restore from SecureStore with an "unavailable, retry" state, scheduled
  refresh and logout.

### Servers and channels (`features/servers`)

- Drawer with the server rail and the channel list by category, with unread,
  mention and muted markers and voice participants under voice channels.
- Create a server, join with an invitation (link or token), leave a server.
- Create text and voice channels and categories; edit (name and topic) and
  delete channels; move a channel up or down.
- Notification preference per server and per channel.
- Mark everything as read.
- Live reaction to lost access, deletion and suspension.

### Channel messages (`features/messages`)

- History with older pages, live delivery and reconnect recovery.
- Send, edit, copy, report and delete from the long-press sheet.
- Reactions, including custom emojis.
- Mentions with a picker.
- Image and PDF attachments from the native picker.
- Read-only channels and active mutes keep the history readable and disable the
  composer, which shows the reason (and the time a mute ends) as its prompt.
- A send the channel rejects is shown above the composer; a lost connection
  stays in the status strip only.
- Server-wide search in the right pane.
- "Personas" in the right pane, next to "Buscar": who can see the selected text
  channel, with avatar and live presence; tapping a person opens the profile
  sheet. Same source and limits as Web: the mention selector, so no roles, and
  the tab is absent where the member cannot write (the pane is then search
  only).

### Direct messages and profiles (`features/directs`, `features/profile`)

- Conversation list and conversation, with attachments.
- Public profile sheet: description, presence, block/unblock, start a DM.
- Private audio call from a conversation.
- Background ringing: while the app is hidden or closed, an incoming call rings as a
  system notification with its own sound; tapping it opens the app, which shows the
  accept/reject screen while the call still rings. When ringing stops the notice is
  replaced by a silent _Llamada perdida_ or _Llamada finalizada_. See
  [background ringing](../../../docs/private-calls.md#background-ringing).

### Notifications (`features/notifications`)

- History of recent mentions and direct messages, refreshed by its live event; a row
  opens its channel or conversation.
- Push registration and tap navigation when the build has Firebase
  configuration.

### Account (`features/settings`)

- Own profile summary at the top of "Vos": photo, name, activity status, custom
  status, email, description and "Miembro desde". "Editar perfil" opens the
  editor (name, custom status, description, avatar; an image over 5 MB is
  refused before upload when the picker reports its size) and a confirmed save
  shows a "Perfil guardado." toast.
- Activity preference, theme toggle (kept across restarts).
- Security: 2FA set-up and disable, PIN, blocked users, push switch, logout.

### Voice and calls (`features/voice`, `features/calls`)

- Join and leave a voice channel, microphone mute, deafen, speaking rings,
  listener mode when the microphone is refused.
- Private calls: ring, accept, reject, cancel, hang up, speaker or earpiece when
  the native module is present.
- Camera in private calls: turn the camera on or off and switch between front
  and back once the call is connected and both sides negotiated video. The other
  person's camera or screen share replaces the avatar; the own camera is a
  mirrored thumbnail.
- Camera and screen sharing in voice channels, with the same buttons next to
  the room controls. Video appears above the seats: the first shared screen or
  camera large, the rest in a row that scrolls sideways. One capture is sent to
  every participant. Members who can only listen, and anyone who joined without
  a microphone, get no video.
- Screen sharing in private calls: "Compartir pantalla" opens Android's own
  consent dialog; the shared screen appears as the "Tu pantalla" thumbnail and
  stops from the same button or from Android's indicator.
- Background audio: a joined voice room and an own private call continue when
  the app is hidden or the screen is locked, with an ongoing notification that
  returns to the app. The camera is turned off on hiding; a shared screen
  continues.

### Server administration (`features/admin`)

General, Roles (with role detail), Miembros, Moderación, Invitaciones, Emojis,
Palabras prohibidas, Métricas and Zona de riesgo, offered according to the
permissions Servers reports. Channel permissions open from the channel sheet
("Permisos del canal").

Transferir propiedad (in Zona de riesgo) confirms the proposal in a second step
and shows the proposer the pending request. The member who is offered a server
sees a banner above every tab with Aceptar and Rechazar.

### Platform status (`features/status`)

A banner while the platform reports an incident.

## Knowingly not built

Client decisions:

- A system call screen: a background call rings as a notification without the
  caller's name or answer buttons, and it cannot be answered from the lock screen.
  It needs a build with Firebase and push enabled for the account. If Android
  refuses the foreground audio session, or the native module is missing, leaving
  the screen still leaves the voice room and suspends calls.
- Reordering categories; moving a channel is by up/down steps only.
- A server roster with roles for every member (the backend reserves it for
  moderators; it stays in server settings).
- Jumping to a search result: it opens the channel at the newest message.
- A ringtone while the app is open (an incoming call is visual there).
- A live preview in the banner cropper (it uses steppers).
- A confirmation before deleting a custom emoji.
- Metrics ranges other than 7, 30 and 90 days.
- A shared source for permission labels: they are written in
  `features/admin/adminModel.ts` and separately on Web.
- TURN relay. Only public STUN is configured.
- Component tests. Only pure `*Model.ts` logic is tested.

Limits that come from the backend contract:

- Categories cannot be renamed or deleted.
- "Mark everything as read" is account-wide.
- Direct messages have no reactions, mentions or search; a conversation starts
  only from a profile.
- A call needs an existing conversation id.
- A proposed ownership transfer cannot be cancelled by the proposer.
- Servers has no read of the ownership offers addressed to a user. The banner
  asks each listed server for its pending request at sign-in and after a
  reconnection; an offer for a server on a page of the list that was never
  loaded appears only when its live event arrives. No push notification is sent
  for an offer, so a closed app learns about it when it is opened.
- "Quitar PIN" only forgets the local link.
- No friends list, typing indicators, pins, replies or threads, embeds, read
  receipts, group DMs, server discovery, invitation preview, role or category
  rename endpoint, or avatar removal.

## Verification status

- `npm run validate` passed at the end of phase 6 of DIS-395: lint, typecheck,
  the Node tests for the model files, and the Android and iOS bundle exports.
- Checked on an Android 16 emulator with a local release APK against the local
  stack, with a Chrome peer using synthetic devices: sign-in, channel messages,
  sending and viewing an image attachment, joining a voice channel, camera and
  screen sharing in a voice channel in both directions, stopping a share from
  Android's own indicator (the button and the remote tile both update), leaving
  the room, and the mono font on the two-step verification key.
- Push, checked on the same emulator with a real Firebase project: the device
  registers after sign-in, a direct message arrives as a system notification
  while the app is in the background, and tapping it opens that conversation,
  also when the app process had been killed. A mention push was not sent.
- Google sign-in, checked on an Android 16 emulator with a Play Store image and
  a real Google account: Credential Manager returns the token, Users creates
  the session and the app opens the workspace. Linking Google to an existing
  password account was not checked.
- **Not checked on a physical device.** Deep links were not exercised, nor was
  video in a voice channel with three or more participants.
