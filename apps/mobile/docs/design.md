# Discordia Mobile Design

`maqueta mobile.pdf` is the visual reference for eight screens: sign-in, registration, servers, server detail, chat, chat with keyboard, voice channel, and profile. It is not proof of behavior or integration.

Use near-black backgrounds, dark blue-gray surfaces, violet brand/focus actions, readable light typography, and consistent spacing, radii, dividers, avatars, and presence indicators. Theme changes preserve hierarchy and contrast. Never convey error, success, activity, or selection by color alone.

Authentication is a one-column labeled form. Server cards show community context. Channels are grouped by category. Chat has contextual header, scrollable messages, and a keyboard-safe composer. Voice uses identifiable participants and large accessible controls. Profile groups identity and local settings.

## Viewport and navigation

Server lists use compact rows with a floating create action. The available
server navigation and sign-out action stay outside the content scroll. A text
conversation replaces the global header and bottom bar with a contextual back
action, independently scrollable history and a keyboard-avoiding composer.

The input grows to four lines before scrolling internally. Older history
preserves the reading offset, and new messages follow the bottom only while
the reader is already there. These are local presentation behaviors; shared
message state, adapters and validation retain ownership of messaging. Android
keyboard, safe-area and rotation acceptance requires a native runtime check.

Profile keeps its header and sign-out control outside the scrolling card. Its
editor avoids the keyboard and wraps actions on narrow screens. Channel deletion
uses a scrollable keyboard-avoiding dialog. Unread badges preserve the existing
Notifications snapshot semantics and wrap beside channel actions.
