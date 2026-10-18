# Discordia Mobile Design

`maqueta mobile.pdf` is the visual reference for eight screens: sign-in, registration, servers, server detail, chat, chat with keyboard, voice channel, and profile. It is not proof of behavior or integration.

Use near-black backgrounds, dark blue-gray surfaces, violet brand/focus actions, readable light typography, and consistent spacing, radii, dividers, avatars, and presence indicators. Theme changes preserve hierarchy and contrast. Never convey error, success, activity, or selection by color alone.

`src/components/ui/theme.ts` owns the native semantic palette, spacing and radii,
matching Web without sharing rendering code. Authentication uses a rounded form
surface with a left-aligned brand and readable labels. Profile separates identity
and editing with matching controls. Do not add placeholder destinations or new
appearance modes. See the [UI redesign inventory](../../../docs/ui-redesign.md).

Authentication is a one-column labeled form. Server cards show community context. Channels are grouped by category. Chat has contextual header, scrollable messages, and a keyboard-safe composer. Voice uses identifiable participants and large accessible controls. Profile groups identity and local settings.

Each channel has a full-width navigation button. Editing, placement and deletion
are exposed only in Channels management. Management opens from one entry, groups
Channels, Roles and permissions (including default roles), Members, Invitations
and Moderation, and retains visited sections while hidden. Hidden sections are
removed from native accessibility. Hardware Back closes management before leaving
the server. Controls wrap with larger system text.

The workspace replaces bottom navigation with a persistent 64 dp server rail.
Profile retains its existing labeled bottom navigation and keyboard behavior.
Text keeps its keyboard-safe composer and visibility-based mark-read behavior.
Voice participants use tiles; calls still retire on route blur/background.
Unread badges have passive freshness feedback and no manual refresh/retry action;
backend events and the existing foreground/reconnect lifecycle recover them.

## Community lounge identity

Use a compact content-first workspace. Home shows only guidance toward the
sidebar, whose 48 px portraits provide server selection. Do not repeat the
server catalog or creation actions in main content.
Server identity, unread feedback and management entry form a compact header;
channel groups, management panels and voice participant tiles use tighter spacing.
Keep readable message typography and full labels, with 8–12 px gaps and 12–16 px
panel padding. Web outer padding is 16–24 px; Android uses 12–16 px and retains
48 dp touch targets. Long names and enlarged system text wrap naturally.

Text chat gives the stream the remaining height and keeps its composer reachable.
Web uses container layout rather than fixed viewport offsets; unusually long
headers and error feedback can scroll within bounded regions on short screens.
Android retains its existing safe-area and keyboard ownership. Preserve platform
motion wrappers/classes, hover/press feedback, reduced motion and the one-time
registration dashboard assembly. Decoration stays hidden from accessibility and
never represents unread activity, participants or availability.

## Motion

Registration fills its disabled Crear cuenta button from left to right as the
existing Shared fields become valid, with a subtle leading bloom and mint-cyan
ready glow. A press compresses the button while the request runs. Failures retain
the safe error, data and glow; an actual field edit releases the retry lock.
Uncertain-504 recovery remains in the existing transport. The root-owned success
2,800 ms effect builds a bright core at the measured button, emits staggered
beams and particles, and expands twin shock rings with layered mint bloom. The
wave covers the screen before revealing the normal authenticated destination
(including a pending invitation) at 1,600 ms, then fades slowly away. Particles
decelerate and the effect runs once without repeated flashes. Session activation stays immediate. Reduced motion skips the
effect and navigation delay, and changing the preference cancels active motion.
The temporary overlay hides underlying accessibility targets and consumes Back;
ordinary navigation, safe areas and keyboard handling remain platform-owned.

A direct registration-to-dashboard arrival assembles once from 2,400 to
3,400 ms, overlapping the final 400 ms of the explosion fade. Header/server
rail appear first; the instruction heading follows at +260 ms and guidance at
+420 ms. Server loading, empty and error feedback stays in the rail.
Existing view identities and request owners remain mounted.
Only this incoming home transition uses no stack slide; its normal slide option
returns at 1,900 ms, while the explosion still covers interaction. Other pages,
pending invitations, login and later home visits keep ordinary transitions.
Accessibility targets, touches and Back remain blocked until 3,400 ms. Reduced
motion skips the sequence and delay; preference changes or route departure
retire it immediately. Data arriving later uses ordinary presentation.

`src/components/ui/motion.tsx` owns 160 ms control feedback and 300 ms entrances using the existing Reanimated dependency and a decelerating bezier curve. MotionPressable preserves disabled state, event callbacks, refs and minimum hit targets. MotionView animates presentation without remounting children; management visibility and accessibility exclusion remain immediate. Messages fade with zero translation so read/layout geometry stays stable. MotionPreference observes the system reduced-motion setting and cancels active motion when it changes. Native stack motion also respects that preference. Do not animate keyboard/composer dimensions or tie business operations to animation completion.

## Expandable server rail

Dashboard, server, management and chat share a 64 dp icon rail. Expansion overlays
content to at most 280 dp, leaving 32 dp for dismissal; content never shifts.
Only the server list scrolls, with the toggle above and create-server/account controls
pinned below. Expanded account controls open the existing profile editor. The
workspace owns its paginated list and unread snapshots above route content.
Before selection, the workspace contains a short instruction to select a server
in the rail, plus guidance to use its + action to create one. It is not a Home
destination: choosing a server replaces the initial route. Creation carries the
selected server through cancellation and Back. Profile dismisses to the existing
workspace with that server context, avoiding duplicate initial routes in Back
history. The overview's switch action expands the rail. The instruction
retains the registration reveal and normal entrances without repeating controls.

Direct icon taps open a server without requiring expansion. Horizontal gestures
start inside the rail, claim after 12 dp only when horizontal displacement exceeds
1.5 times vertical displacement, and commit beyond 48 dp. An initially vertical
gesture remains vertical for the whole contact. A toggle provides the same action
for assistive technologies. Back and the backdrop close the rail before underlying
navigation; management's Back handler is suspended during expansion.

Background content receives a static 6 dp view blur on Android 12+, with a dark
scrim fallback on older devices. The rail remains sharp and underlying targets
are hidden from accessibility and touch. The extension slides through transforms;
selection compresses its portrait for 120 ms, collapses for 180 ms and navigates
once. Reduced motion skips presentation delays and cancels interpolation live.
Expansion does not blur the Expo route, replace a feature owner or stop voice.

The native content wrapper stays materialized when the filter changes. Removing
blur and navigating in one reduced-motion commit must not make Fabric reparent
an existing list. Route blur cancels pending rail navigation and closes hidden
expansion. The workspace list and account metadata refresh on subsequent route
focus, while changing a retry callback alone does not trigger another read.

Server-list taps remain handled while the chat keyboard is visible, so choosing
a server navigates on the first tap rather than only dismissing the keyboard.
