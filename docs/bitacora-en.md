> English translation of [`bitacora.md`](bitacora.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# Project logbook

## Checkpoint 1

### Valentín Bersi

Stories:

- DIS-43 Send a message in a channel
- DIS-75 View unread notifications

Stories contributed to:

- DIS-20 Password recovery
- DIS-34 Create channel
- DIS-40 Delete channel
- DIS-74 Mark notifications as read

General work:

- First Render deployment

### Camilo Sassone

Stories:

- DIS-17 User registration
- DIS-20 Password recovery
- DIS-21 Email and password login
- DIS-29 Generate invitation
- DIS-31 Join a server through an invitation
- DIS-48 History and reconnection
- DIS-74 Mark notifications as read

Stories contributed to:

- DIS-40 Delete channel
- DIS-43 Send a message in a channel

General work:

- Domain decision documentation

### Federico Nemirovsky

Stories:

- DIS-23 Create server
- DIS-34 Create channel
- DIS-40 Delete channel

### Ignacio (Nacho) Ramírez

Stories contributed to:

- DIS-17 User registration
- DIS-21 Email and password login
- DIS-22 View own profile
- DIS-23 Create server
- DIS-26 Edit profile
- DIS-34 Create channel

### Ariel Salmaso

Stories contributed to:

- DIS-40 Delete channel
- DIS-43 Send a message in a channel
- DIS-48 History and reconnection

### Agustín Pérez R.

Stories:

- DIS-22 View own profile
- DIS-26 Edit profile

## Checkpoint 2

### Valentín Bersi

Stories:

- DIS-25 Delete server
- DIS-36 Manage server settings
- DIS-59 Create role
- DIS-60 Edit role permissions
- DIS-61 Assign a role to a member
- DIS-62 Delete role
- DIS-63 Set the default role for new members
- DIS-66 View members by role
- DIS-68 Ban a server member
- DIS-268 Receive live unread updates

Stories contributed to:

- DIS-85 Suspend an entire server

General work:

- UI redesign
- One-command local Docker Compose stack

### Camilo Sassone

Stories:

- DIS-27 Leave server
- DIS-32 Federated provider login
- DIS-50 Leave a voice channel
- DIS-51 Join a server voice channel
- DIS-52 Mute own microphone
- DIS-53 View connected participants
- DIS-56 Locally mute another participant
- DIS-80 Suspend a user platform-wide
- DIS-82 View the platform server list
- DIS-84 View the user list with filters

General work:

- WebSocket messaging on Web

### Federico Nemirovsky

Stories:

- DIS-19 PIN registration
- DIS-35 Edit channel
- DIS-41 Reorder channels
- DIS-85 Suspend an entire server

### Ignacio (Nacho) Ramírez

Stories:

- DIS-33 Transfer server ownership
- DIS-42 Organize channels into categories
- DIS-67 Temporarily mute a member

Stories contributed to:

- DIS-80 Suspend a user platform-wide

General work:

- Hotfixes for the first deploy

### Ariel Salmaso

Stories:

- DIS-45 Edit message
- DIS-47 Delete message
- DIS-49 Search messages
- DIS-69 Revoke ban

Stories contributed to:

- DIS-82 View the platform server list
- DIS-84 View the user list with filters

## Checkpoint 3

### Valentín Bersi

Stories:

- DIS-78 Push notifications
- DIS-86 View a user or server investigation file
- DIS-87 View a server's activity metrics
- DIS-88 View global platform metrics
- DIS-89 Export metrics to CSV
- DIS-90 Member growth chart
- DIS-92 Manage custom server emojis

Stories contributed to:

- DIS-83 Delete a server from the backoffice

General work:

- Unified toasts
- CI/CD with Render auto-deploy

### Camilo Sassone

Stories:

- DIS-54 Start and receive a private voice call
- DIS-55 Speaking indicator
- DIS-57 Screen sharing
- DIS-58 Video in calls
- DIS-65 Override a role's permissions in a specific channel
- DIS-81 Reactivate a suspended user
- DIS-91 Platform status and incidents

### Federico Nemirovsky

Stories:

- DIS-18 Two-factor authentication (2FA)
- DIS-39 Block and unblock users
- DIS-64 Reorder the role hierarchy
- DIS-70 View the moderation audit log
- DIS-72 Report a message or user
- DIS-83 Delete a server from the backoffice

### Ignacio (Nacho) Ramírez

Stories:

- DIS-24 View public profile
- DIS-28 Custom status
- DIS-71 Kick a server member
- DIS-76 Mute notifications for a channel or server
- DIS-77 Configure notification preferences
- DIS-79 Notification center with history

General work:

- Web and Android client bugfixes

### Ariel Salmaso

Stories:

- DIS-30 Activity status
- DIS-37 Send a direct message (DM)
- DIS-38 Attach files to messages
- DIS-44 Emoji reactions
- DIS-46 Mentions
- DIS-73 Automatic banned-word filter

Stories contributed to:

- DIS-81 Reactivate a suspended user

## Final delivery

### Valentín Bersi

General work:

- Real-time WebSocket events instead of polling
- UI refactor
- Finishing the missing requirements

### Ignacio (Nacho) Ramírez

General work:

- Bugfixes to the public profile, Android bottom sheets, and profile photo upload

### Ariel Salmaso

General work:

- Bugfixes to DMs, attachments, permissions, and avatars on Web and Android
