# Discordia Web Design

`maqueta web.pdf` is the visual reference for eight screens: sign-in, registration, servers, server detail, chat, chat composer, voice channel, and profile. It is not proof of behavior or integration.

Use near-black backgrounds, dark blue-gray surfaces, violet brand/focus actions, readable light typography, and consistent spacing, radii, dividers, avatars, cover art, and presence indicators. Theme changes preserve hierarchy and contrast. Never use color as the sole state signal.

The persistent sidebar exposes Servers, DMs, Search, Alerts, and Profile. Authentication uses labeled forms. Server cards carry cover, activity, and action. Channels are left-aligned, chat uses a contextual header and anchored composer, voice uses identifiable participants and unambiguous controls, and profile groups identity with local settings.

## Viewport and navigation

The authenticated shell keeps its compact navigation rail within the viewport;
server lists, forms and profiles scroll independently. Below 700 px the same
available destinations form a horizontal navigation strip. Profile and servers
share that shell without changing their routes or adapters. Above 1000 px,
chat also exposes the current server's text channels in a contextual panel;
narrower windows retain the back action to the server channel list. Unimplemented
actions are omitted rather than presented as working destinations.

Channel conversations have a contextual header, an independently scrollable
history and a bottom composer. New messages follow the bottom only while the
reader is already there; loading older history preserves the reading offset.
The multiline input grows to four lines before scrolling internally.

The integrated shell retains profile editing, recovery, invitations, channel
creation/deletion, and unread indicators. Channel rows wrap management actions
without squeezing names; the contextual channel panel also exposes accessible
unread markers from Notifications without marking fixture messages as read.
