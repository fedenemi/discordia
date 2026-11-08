# Discordia Web Design

`maqueta web.pdf` is the visual reference for eight screens: sign-in, registration, servers, server detail, chat, chat composer, voice channel, and profile. It is not proof of behavior or integration.

Use near-black backgrounds, dark blue-gray surfaces, violet brand/focus actions, readable light typography, and consistent spacing, radii, dividers, avatars, cover art, and presence indicators. Theme changes preserve hierarchy and contrast. Never use color as the sole state signal.

The community workspace exposes the implemented Servers and Profile destinations.
Do not add placeholder DMs, Search or Alerts destinations. The current redesign
inventory and verification boundaries live in [UI redesign](../../../docs/ui-redesign.md).

`src/theme.css` owns semantic presentation tokens: near-black canvas, blue-gray
surfaces, violet actions, muted readable text, 12 px controls and 20 px cards.
Feature styles consume these tokens rather than introducing new palettes.
Authentication uses a quiet brand panel beside a compact, labeled form; it becomes
one column on smaller screens. Profile separates identity from editable information.
Loading, empty, pending, success and error states retain accessible text and focus.

Profile opens as a centered native modal over the mounted dashboard, with a dark
backdrop and matching blur on the dashboard content and fixed sidebar. The card
is capped at 480 px, titled "Editar perfil", with a compact close control. Editing
places the 96 px avatar beside the name field, then a full-width description
with a default minimum height of 128 px and a small
action row. Tight padding and spacing replace the large cover, repeated headings
and identity column; small viewports retain readable fields and scrolling.
It keeps its existing identity, editable information,
loading and save controls, and scrolls within short viewports. Its internal
close button, backdrop activation and Escape dismiss it; focus returns to the
opener or the rail toggle when the account pencil is collapsed. Browser Back also
dismisses the modal. `/profile` and `/profile#edit-profile` remain valid entry
links, with the dashboard behind them. Opening and closing Profile retain the
active server/conversation and its drafts without remounting workspace owners.
The modal stays centered, fading in and sharpening from a 12 px blur over 180 ms.
Dismissal, including browser Back, blurs and fades it out over 140 ms. Dashboard
and sidebar blur, plus backdrop dimming, progress with the same timing. The native dialog
retains focus containment and scroll locking until exit completes; form state is
discarded afterward. Reopening interrupts dismissal. Reduced motion skips the
fade and blur transitions, including when enabled during an exit.

The avatar itself opens the image picker, with no separate photo upload field.
Missing or failed profile photos use the sidebar's shared user outline icon
instead of name initials.
Hover or keyboard focus blurs the avatar and reveals a centered pencil. A chosen
image previews locally and is uploaded only with Save changes; cancellation
discards it. Upload errors appear beside the avatar without persistent format or
size helper text, and pending saves
disable the picker. The same avatar action enters editing from the profile view.
Canceling the native file picker leaves the modal, draft and previous image
selection intact; its bubbling cancel event does not dismiss the profile dialog.
The form's Cancel action dismisses the modal and discards the draft. Save changes
dismisses it only after the existing editor reports success; validation and save
failures keep the modal open with its draft and error feedback.
Save changes remains disabled until the existing Shared update builder detects
a name, description or avatar change, and disables again when text edits are
reverted. Unchanged forms also ignore keyboard submission.

## Community navigation

Create server opens a compact native modal over the current workspace, using
Profile's dimmed backdrop, dashboard/sidebar blur, focus containment and focus
return. The active conversation remains mounted with its draft. The server image
opens the file picker directly, with a pencil overlay on hover or keyboard focus,
local preview and an optional removal action. Existing image validation, pending
creation and uncertain-request recovery remain in Shared. Cancel, close, backdrop
activation and Escape dismiss the form when creation is not pending; canceling
the file picker keeps the draft. The `#create` deep link and browser Back remain
available.

Create server shares Profile's 180 ms opening fade and blur sharpening, and its
140 ms closing blur and fade, including matching backdrop and workspace timing.
The native dialog, draft and focus containment remain mounted until dismissal
finishes. Reopening interrupts the exit, and reduced motion skips the transitions.

The workspace keeps a server icon rail beside dashboard, server overview,
management and chat. Its plum-violet gradient contrasts with the cooler channel
panel. A persistent two-pixel violet edge and shadow mark the actual collapsed
column boundary; expansion moves that separation to the overlay panel's edge.
It reserves 96 px at 1100 px and wider, otherwise 88 px.
Fine-pointer hover or keyboard focus expands it over content to 344 px, bounded
by the viewport with a dismissal strip. Touch users can swipe horizontally from
inside the rail or use its explicit toggle; tapping a compact server icon opens
that server directly. The expanded panel blurs the background by 6 px and blocks
its interaction/accessibility. Escape, backdrop activation, the toggle and a
left swipe explicitly collapse it. Mouse departure also collapses it, except
while a modal is open or a top-layer menu is being dismissed. Focus movement
alone does not collapse it.
Keyboard focus stays contained while expanded.

Only the server list scrolls. The expansion toggle stays above it, and create-server plus account
controls stay pinned below. Server cards share the same width; expanded server
names stay on one line and truncate with an ellipsis, with the full name available
in their accessible label and title. Account edit actions appear when expanded.
Search stays above the scrolling list and filters server names locally, ignoring
case and accents. An active query automatically loads remaining pages through the
existing list owner, one at a time, so matching covers every membership without a
backend search endpoint. Matches appear as pages arrive, with search progress
until pagination completes; no-match feedback waits for the complete list. Errors
stop automatic reads and retain retry plus explicit incomplete-search feedback.
Clearing or collapsing stops further page requests; an already pending read stays
under the list owner's existing lifecycle. The compact search icon expands and
focuses the field; hover expansion does not steal focus. Collapsing shows all
icons, and reopening restores the search text unless a server was selected.
Selecting a server clears the query after the existing press/collapse sequence,
so the next expansion shows every loaded server. Ordinary browsing keeps manual
pagination until search has loaded the remaining pages.
The expanded account card includes a sign-out icon beside the pencil, each with
a 44 px target and an accessible label. It reuses the existing logout operation,
disables duplicate clicks while pending and displays logout errors in persistent action toasts.
Its icon turns red on hover while retaining the pencil button's background and
border highlight.
The profile modal has no logout footer; sign-out stays in the sidebar account card.
The workspace shell owns the paginated list; badges
reuse the existing notification coordinator. Missing or failed server icons show
the first letter of every word, preserving its capitalization. One or two words
keep the current font size; three, four and five words use progressively smaller
sizes, with no further reduction after five. Longer strings stay centered and
clip at both square edges, including partial letters, rather than using ellipses.
The rail, community icon fallback and channel-panel initial share this treatment.

Before the first selection, the workspace shows a short instruction to choose a
server in the rail and use its + action to create one. It has no Home destination
or duplicate server cards. This initial guidance uses a compact rounded violet
panel with a lavender border and soft glow over a darker violet canvas gradient.
Center the panel horizontally and vertically in the content area beside the rail;
allow scrolling when enlarged text or a short viewport needs more space.
Keep its text readable and its existing entrance/reveal motion intact; the color
treatment is scoped to the initial workspace, not server pages or forms.
After selection, blank history entries, creation
cancellation and return from Profile restore the selected server. The App retains
that presentation choice only for the current login session. Changing servers
uses the rail. Unread retrieval runs without user-facing loading, stale,
recovery or retrieval-error messages. Global mark-all-read buttons are
removed from the rail and server overview. Right-click, the keyboard Menu key or
Shift+F10 opens a server card's menu with opening and server-scoped mark-all-read
actions. A native modal top layer escapes clipping, contains focus and closes
before the rail on Escape; dismissal restores the card's focus.
Marking a server as read closes only the menu on success and shows no success
indicator. The sidebar stays expanded. Opening a different server collapses the
sidebar when its server identity changes; reopening the current server does not.
The menu's open action itself only dismisses the menu and requests navigation.

Server-scoped marking uses the existing unread snapshot, latest retained message
history and individual channel read-progress commands, never account-wide
mark-all. Notifications refreshes the selected server after success or partial
failure. It does not navigate or replace chat/voice owners. New messages,
inaccessible history or a deleted-only unread tail can leave unread state; the
action reports incomplete work for an explicit retry rather than clearing badges
optimistically. The workspace owns cancellation and pending/error feedback beyond
the menu's lifetime. No new backend endpoint or Shared contract is introduced.
The rail retains the existing account-wide mark-all command as a compact footer
action when its adapter supports it. This is distinct from each server's context
menu command. Partial failures stay visible without clearing badges locally.
Unread freshness is a quiet, noninteractive indicator with accessible error or
recovery text, including while collapsed; it never requests a snapshot.

Selection compresses the portrait to 0.92 for 120 ms, then opens the server
overview once. A changed server identity collapses the panel over 180 ms while
that server opens. Content focus waits until the collapsed content is reachable;
explicit dismissal on the same page preserves the toggle's focus.
Hover grows portraits to 1.05.
Each server occupies a separate rounded card. Fine-pointer movement tilts its
visual surface according to the pointer position, with a lifted shadow and local
highlight. The pinned create-server control uses a brighter background, border
and plus icon on hover, without tilt or lift. The account retains its static padded
surface without hover movement or glow; profile editing stays
available only through the edit button alongside the account name when expanded.
The account is a static 56 px row with a user outline icon and a single-line name
that truncates with an ellipsis. Its pencil and sign-out actions use dedicated 44 px grid cells,
above the background, with visible keyboard focus and no hover movement.
The pencil button shares the create-server action's background, border and icon
highlight on hover while the account card itself stays static.
The create-server card matches the account's 56 px height. Dividers separate the
server list, create-server action and account row in both rail states.
The plus and user icons share a 26 px outline, rounded 1.8 px strokes and muted
lavender color inside a 48 px slot; neither icon has a separate border.
The top expansion toggle uses the same outline style and size, with a chevron
that points toward expansion or collapse.
The card extends 8 px before its portrait for image padding without
moving the icon or hit area on expansion. Cards have equal side insets of 16 px
on desktop and 12 px on narrower screens in both rail states.
The scrollport reserves horizontal and
vertical gutters for the lifted edges; the expanded panel permits those effects
outside its border. Hover lifts 6 px, adds depth and tilts up to 12 degrees.
The button's hit area remains stationary; keyboard focus outlines the
whole card, and touch uses the existing press feedback. Reduced motion removes
the tilt, lift and compression immediately, including during an active hover.
Stationary hover cannot reopen a just-dismissed panel. Route/session replacement
cancels pending selection; live reduced motion completes an accepted selection
immediately. Hovering, focusing and expanding never remount page owners.

The server workspace still owns one authorized navigation read/watch shared by
the channel panel and active conversation. Below 768 px the channel panel becomes
a modal drawer during conversations and an inline list on server overview.
Existing hash routes, dialog focus/Escape and browser Back remain valid.
Before choosing a channel, each server introduces its name and invites the member
to open a text or voice channel in a centered card matching the initial dashboard.
The current login remembers the last selected channel per server. Selecting a
channel replaces its introductory history entry; server rail selection and older
bare-server history entries resolve to that channel afterward. Reloading a
channel URL still opens that channel; the selection memory itself is in memory
and ends with the mounted login workspace. The sidebar name is static, and channel
headers have no return-to-introduction button. Unavailable channels direct the
member to choose another channel from the sidebar.
Administration opens from the channel sidebar, including after channel selection.
Closing it restores the selected channel and trigger focus. Conversation and
presence owners remain mounted while management is visible.
The channel sidebar header shows only the server name above its divider. Under
"CANALES", category headers toggle their channel lists while retaining mounted
presence owners. Channel rows use the server rail's rounded violet card surfaces
at a compact 36 px height, with an outlined selected state. Moving the pointer
across a channel card adds the rail's moving highlight with a subtler
2 px lift, 3-degree tilt and 1.01 scale. Only the inner card surface moves, keeping
the hit area steady; reduced motion removes tilt, lift and press scaling.
On desktop, dragging
the right divider adjusts the sidebar from 200 to 420 px, starting at 264 px;
focused-divider arrow keys adjust by 10 px, and Home/End select the limits.
Width and collapsed categories stay local to the mounted sidebar. The resize
handle is hidden in the mobile inline list and modal drawer.

Server management opens one workspace with Channels, Roles and permissions,
Members, Invitations and Moderation. A labeled navigation card groups Channels
and Roles under “Estructura del servidor”, with Members, Invitations and Moderation
under “Comunidad”. The header identifies the server and offers a return to channels.
Each destination has an icon, a short description and separate task cards:
role catalog, permissions and default selection; member assignments; invitation
access; moderation. Channels uses compact columns of section cards, starting with
synthetic General and then the persisted categories. Cards fit two or three across
when width permits and one on narrow screens. Cards stack independently within
each column, without aligning their lower edges or reserving shared row heights.
Section cards contain their inline
size, and administration reserves its scroll gutter, so opening a channel form
preserves card widths and the layout's columns. There is no separate creation or
organization container. A dashed plus card creates a section; a smaller dashed
plus inside each section opens channel creation in that category. Creation sends
the category with the existing request, rather than creating and then moving.
Failed submissions retain their drafts. Successful creation closes its own form
and refreshes navigation. Each open channel form has independent field IDs.
Channel creation and editing use compact forms with one title, short field labels
and a two-line optional topic. Creation places the type switch below the full-width
name field. Repeated
eyebrows, instructional copy, placeholders and persistent length hints are omitted;
validation limits remain in Shared, and field/server errors appear when needed.
The edit modal uses a narrower 420 px card with tighter header/body spacing.
The creation type control is a pill switch labeled Texto/Voz with a sliding violet
thumb. Tap/click, Space/Enter, directional keys and horizontal swipes select the
type. Dragging previews the thumb; release commits once, while pointer cancellation
keeps the original type. Vertical touch scrolling remains available. Pending
creation disables the switch, and reduced motion removes its transitions.
Channel rows use pencil/trash icons, truncated names and compact spacing. Authorized
members can drag rows between sections, including back to General. Highlighted
drop targets and the grip button's keyboard/touch placement picker share the
server-wide navigation-order owner. Compact paired chevrons order categories and
channels beside the existing pencil/trash controls, using matching borders,
violet hover/focus and disabled states. Each command captures the observed order
revision; moving between sections appends in the selected destination. Moves are
serialized across the board; a failed move keeps its
source grouping and error, with no automatic retry. Only acknowledged navigation
refreshes change grouping. Section and placement controls retain existing access
hints; Servers still authorizes every request.
Channel editing opens in the same centered native workspace modal as Profile,
including its dimmed backdrop, dashboard/rail blur and 180/140 ms entrance/exit.
Cancel, close, Escape and backdrop dismissal are blocked during a pending save.
Errors preserve the draft; success dismisses only after acknowledgement. The
form stays mounted through dismissal, retains native keyboard containment and
scroll locking, restores opener focus and respects reduced motion.
Exact-name deletion confirmation stays inline above the columns, with its divided
header, muted description and padded form body. Deletion is an accessible region rather than a dialog; the
existing warning, required name, pending controls, refresh and failure feedback
remain visible in the section. Editing retains its name/topic draft and save flow.
Role catalogs, permission editing,
and member assignments open directly inside their administration
destinations, with no extra entry button, popup, close control or keyboard focus trap.
Roles and permissions uses the same icon, title and description heading as Channels,
followed directly by the expandable role list, without a catalog heading,
enclosing section cards or routine catalog status copy. The dashed add-role item remains at the end; loading, empty, error,
recovery and pagination controls appear only when relevant.
Opening a role places its paginated
member list and grouped permission checkboxes inside that card, with no separate
member or permission entry buttons. One card owns the existing editor at a time.
Permissions occupy the left column and members the right, stacking in that order
on narrow cards.
Member rows show an avatar followed by the name, without account IDs or manual
member/name refresh buttons. The current user's photo comes from the existing
profile observation; the name-only lookup supplies no other photo URLs, so those
members use the existing avatar fallback. Member paging remains available.
Each role's member column includes an inline Add member picker with a search
field and styled dropdown of matching names, filtering
loaded observations without case or accent sensitivity. Typing clears the
previous membership selection; choosing a result captures its membership UUID.
Further roster pages remain available through the existing load-more action.
The existing current-member, profile-name and assignment hooks remain its owners; selecting a resolved
member reads their assignments before enabling Add. Existing assignments disable
the action, and partial reads expose continuation controls. Acknowledged additions
refresh the represented role-member list. A retained owner preserves selection
and uncertain results across card/section changes; pending assignments fence
role writes and selection, and recovery only rereads without resending a command.
Expanded cards use short Members/Permissions headings without repeating the role
name, hierarchy position, permission explanation or normal list-completion status.
Loading, empty states, errors and recovery feedback remain visible when relevant.
Unsaved changes require saving or explicit discard before switching or collapsing.
Discard restores the current permission baseline while keeping the role expanded
and its member list selected. It does not clear conflict/recovery restrictions.
The permission actions are Discard changes and Save permissions; there is no
Use saved permissions button. Recovery requiring a fresh review directs the
person to reload the page instead of bypassing the existing save restrictions.
Saving is disabled while the permission draft matches its baseline. Each
acknowledged save shows a small bottom notification for 3.5 seconds instead of a
saved-permissions card. The retained workspace observes saves once, so expanding
a role again does not replay the notification. It slides upward without taking
focus and respects reduced motion. Action errors use persistent red toasts with copy and close controls; recovery instructions remain inline. See [action feedback](../../../docs/action-feedback.md).
Member reads still follow the selected role, and catalog/member paging and recovery
remain available. Non-default role deletion stays inside the expanded card.
The catalog has no manual refresh button. Reloading the page reads it again;
mutation follow-up reads and the load-more action keep their existing behavior.
A dashed list item with a centered plus opens a single inline role-name field.
Enter submits it; Escape dismisses creation and preserves the draft. The field
also dismisses on an outside click, restoring the dashed plus without moving
focus away from the clicked control. Drafts and uncertainty state remain retained.
The field
has no trailing plus or create/cancel buttons. Pending writes block dismissal, and acknowledged
creation returns to the plus.
The acknowledged snapshot remains retained until another explicit plus click
starts a new role, preserving duplicate-submission and uncertainty safeguards.
The Members destination is a searchable directory of expandable avatar/name
cards, sharing the role list's rounded surfaces and chevrons. Compact headers keep
the avatar and name on one line, truncating long names. Each expanded
member contains assigned roles with removal controls and a role picker for
adding assignments, alongside Servers' evaluated permission eligibility,
owner/admin flags, explicit grants and mute restrictions. Columns stack on
narrow cards. Search filters loaded names without case or accent sensitivity;
paging and contextual error/recovery actions remain available. The existing
scoped member hooks retain mutation state outside the expanded presentation.
The add-role field and the role catalog's member picker share a searchable
dropdown with rounded surfaces, highlighted choices and keyboard navigation.
Search filters loaded roles or resolved member names; arrows move through
choices, Enter selects, and Escape or clicking away dismisses the dropdown.
Pending assignments disable selection and search; only resolved, current
membership names and fresh, complete assignment reads enable role changes.
Visited sections retain their owners and drafts when
hidden; returning to Roles resumes its selected-member reads. Deletion consent
stays inline with its existing confirmation and reconciliation focus behavior.
Invitation creation/catalogs and moderation lists share the bordered, rounded
surfaces and compact spacing. Both use the destination heading followed directly
by searchable, expandable lists, without nested introduction cards. Invitations
filter loaded identifiers; each compact row expands to show dates, usage and inline
revocation. A dashed plus opens the compact expiry/use-limit form at the end of the
list. Cancel restores the plus while retaining the draft; successful creation keeps
the one-time link visible until it is explicitly forgotten or revoked. The link is
not included in search or persisted. Metadata remains a last-read observation.
Moderation keeps compact Members/Active bans tabs and filters loaded names, account
IDs and ban reasons. Each row shows an avatar and name on one line, with a status
capsule when relevant; identity, mute details, ban audit and actions live inside the
expanded card. Account IDs remain available to distinguish duplicate names.
Normal refresh buttons and list-completion copy are omitted; contextual read/name
recovery and explicit pagination remain. Search and collapsing are blocked while
a confirmation is selected. Invitation drafts, one-time links
and revocation state stay mounted across section switches. Moderation confirmations
and ban-catalog focus recovery follow the visible section; “Cerrar y resolver después”
returns to channels while retaining the uncertain operation for the next visit.
Ban, mute (apply or lift), and ban-revocation confirmations appear as inline cards
inside Moderation, without a popup, backdrop or focus trap. Selecting an action
focuses its card; completion or cancellation returns to its row, falling back to
a catalog control when the row disappears. Escape cancels only before a pending
or uncertain operation. Switching administration sections preserves captured
intent and recovery state while leaving focus to the section navigation.
Member and ban-list action controls remain disabled while a confirmation is
selected, keeping the previous one-operation-at-a-time interaction without a modal.
Permission checkboxes are grouped into administration
and security, channels and messages, voice, and invitations. Navigation stacks
above the content on smaller viewports and keeps full destination labels visible.
Sections mount on first use and remain
mounted when hidden, retaining operation drafts and uncertain outcomes. Closing
management restores focus to its entry. Default-role selection lives inside each
expanded role as Set as default, with no separate welcome-role section. The
current default keeps its name-adjacent capsule and has no redundant selection
action. The role workspace shares the default hook's bounded catalog, so badges,
permissions and candidates use the same loaded observations. Pending writes and
dirty permission drafts disable default selection. An acknowledged selection
refreshes the catalog; uncertain results stay blocked until a page reload, and
the retained owner survives section switches. The setting affects future joins
without reassigning existing members.
The channel sidebar offers contextual management through right-click menus on
channels, section headers and its background, also reachable with Menu/Shift+F10.
Menus create sections and channels in the selected section, edit channels with the
existing blurred workspace modal, and open exact-name deletion inline in the sidebar.
Creation uses the same compact forms in a workspace modal; pending writes block
dismissal and failures retain drafts. Existing permission hints gate these actions.
Holding the left mouse button and dragging a channel onto a section, including
collapsed sections and General, uses the board's shared versioned move interaction.
Drop targets highlight, and a drag never opens the channel. A menu placement picker
provides keyboard access. All acknowledged writes refresh the single navigation
owner; failed moves remain in place with read recovery and no automatic retry.
Conversation, voice presence and call owners remain mounted. The sidebar has no
persistent editing/deletion toolbar.

Text channels use a compact header, independently scrolling stream and anchored
composer. All app scrollbars share the theme's thin muted-violet thumb and
transparent track, including the message stream, server rail, channel sidebar,
forms and dialogs. The WebKit fallback retains rounded thumbs and a muted hover.
The composer is a single-line
text field with an inline, accessibly
labeled send icon. Enter submits through the existing send operation. There is
no visible character counter; exceeding Shared's 2,000-character limit turns
the field red immediately, announces the limit and disables the send button.
Existing validation and uncertain-send recovery still own draft handling.
Submitting by Enter or the send icon focuses the composer without scrolling.
During an in-flight send it becomes read-only rather than disabled, retaining
focus while protecting the pending draft. Acknowledgement clears the draft and
unlocks typing in the same field; failures retain that draft for recovery.
Adjacent messages with the same author ID share their visible sender identity:
only the first shows the avatar and name, and subsequent rows align beneath its
text with compact spacing. Every message retains its own article, sequence,
hover/focus highlight, editing and deletion controls; content is never merged.
Other senders show their profile names through the existing Users lookup, batched
by distinct author IDs and reused within the active channel and login. Unknown
profiles and lookup failures retain the generic sender label; navigation and
logout cancel pending reads and discard cached names.
Hover, focus and editing highlights retain 12 px corners at the outer top/bottom
of an uninterrupted author group, and use 3 px corners along its inner edges.
The existing small gaps between individual rows remain visible.
Chat avatar fallbacks use the existing user-outline icon instead of initials.
All authors use authenticated profile summaries keyed by author ID; missing or
failed images use that fallback. Distinct authors share bounded lookup results
within the active channel and login, without one request per message.
With a fine pointer, a horizontal pencil and red trash toolbar appears only on
its row's hover or keyboard focus. Touch keeps these controls visible so actions
remain reachable without hovering. The toolbar floats over the row's upper-right
edge with its own muted surface and shadow, without reserving a message column
or changing text flow. Edit is shown only for editable own messages; deletion
keeps the existing ownership/moderation admission and confirmation. Dismissal
restores the corresponding action when available, otherwise the next row or composer.
Remote deletion of a focused action uses that same fallback after layout settles.
It checks the retained stream's server/channel identity so navigation cannot
pull focus into a different conversation.
Editing replaces the message text with a plain-text editable surface in place,
without a textarea, visible label or action buttons. The row has a violet
highlight. Enter saves through the existing edit owner, Escape cancels, and
Shift+Enter inserts a line break; composition Enter never submits. Validation,
pending and uncertain-save behavior stay in Shared, and errors remain visible.
All message action toolbars are hidden while editing. When the edited row is
fully above or below the message scroller, a small notice appears at that edge.
Activating it centers the row and restores editor focus without changing its
draft. Reduced motion uses an immediate scroll. Observers/listeners belong to
the active edit and are removed when it ends or the conversation changes.
Continuation rows retain the sender name for assistive technology. Changing the
sender starts a new visible identity, including after history or deletion updates.
Web voice uses a full-height call surface with the text channel's title row,
spacing, divider and connection-status badge. The call body contains a centered
pre-call identity and join action, a participant grid while joined, and a
bottom control bar with round microphone, silence-everyone and red hang-up controls.
Call controls use icons without visible captions or routine microphone/playback
status sentences; accessible names, hover titles and pressed states remain.
Large participant cards show a slashed headphones badge when silenced, otherwise
a slashed microphone badge when muted, and no badge when neither is active.
Each visible badge retains an accessible state label. Remote silence state remains
unavailable until the deferred backend contract supplies it.
Microphone errors and announcement retry remain visible when needed. Silence everyone
uses a headphones-only icon without a microphone boom. Microphone and headphones icons gently settle as their mute
slash draws or retracts over 180 ms; reduced motion changes them immediately.
Silence everyone
mutes all playback on this browser and the outgoing microphone. Unmuting the
microphone also turns silence everyone off. Turning silence everyone off directly
restores playback and leaves the microphone muted. Individual participant mute and
microphone announcement/retry remain separate. Participant cards are equal 16:9
rectangles with a centered portrait and a truncated name at the bottom right.
The grid observes the actual available call area, chooses rows/columns that
maximize card size, and centers an incomplete final row. Sidebar resizing and
participant changes recompute the grid without remounting the call or playback;
small viewports retain readable cards in a scrolling region.
Each joined remote participant's right-click menu contains the round speaker
control with its slash transition and muted red hover styling, plus a local
0–100% volume slider. These controls are absent from the card surface. Menu/Shift+F10
opens the same menu from a focused card; an overflow button supplies keyboard and
touch access. A native dialog escapes clipping, contains focus, retains slider
focus while adjusting volume, and restores the card on Escape or dismissal.
Volume changes
only that received audio element and never signal or change outgoing capture.
Mute and silence-everyone override playback without discarding its selected level.
Zero volume shows the speaker as muted; its unmute action restores 100% if still
at zero. Levels remain in memory during the call and reset on participant removal,
call replacement, failure or departure. Native audio players appear when
autoplay is blocked so playback can still be started explicitly. Pending joins
retain cancellation; connection and permission failures retain their safe retry.
Connecting rings respect reduced motion and never indicate speaking activity.
While joined, participant portraits in the grid and channel sidebar gain a green
halo when their existing audio stream has activity. One call-owned Web Audio
context measures local microphone and received streams without new capture,
playback routing, recording or signaling. A short release bridges pauses between
words; muted, ended and unavailable tracks remain inactive. Analysis continues
across screen navigation and is disconnected on call teardown. This is an audio
level indicator, not speech recognition; an observer preview has no media and
cannot show activity. The halo transition respects reduced motion.
Calls continue while browsing other channels or servers and opening Profile.
Both sidebars show the current voice channel and server, with return-to-call,
microphone, silence-everyone and hang-up controls sharing the call screen's state.
The server sidebar shows its call card only when that server hosts the call;
the main sidebar keeps its card available across all servers.
Under voice channels, the existing presence watch renders compact participant
rows with round portraits and a single-line name truncated with an ellipsis;
the full name remains available in its title and accessible label. A slashed
headphones icon takes precedence over the slashed microphone icon, never both.
The current local participation uses its immediate microphone/silence-everyone
state and the already loaded own-profile photo. The current backend exposes only
names and microphone mute for other participants: their portraits use the user
outline fallback pending DIS-297, and no remote silence state is inferred from
microphone mute. No additional profile requests or voice watches are created.
The collapsed main rail hides channel/server names and the green headset return
shortcut, retaining only microphone, silence-everyone and hang-up controls with
accessible labels. Microphone errors and retry remain available in both cards.
Viewing another voice channel does not join it. Joining it explicitly ends the
previous attempt before opening the new one. The workspace owns playback and mute
choices, so remounting a channel screen neither restarts audio nor resets controls.
Before joining, an occupied voice channel shows its current participants in the
same large cards as a joined call, using the server workspace's existing presence
feed and resolved names. The viewer is not inserted into the roster. The join
button remains visible; local participant audio controls appear only after
admission. Previewing never requests microphone access, creates media peers,
plays the room's audio or leaves a call in another channel. Empty rooms retain
the existing welcome surface, and pending/error join feedback stays visible.
Hang-up, session/workspace departure and call failure release media.
Camera has an explicit on/off control in the call footer and both current-call
sidebar cards, with accessible pressed/pending states. Starting capture can be
cancelled; its late result is discarded. Active participant cards show video
inside the existing 16:9 shape, keeping names, microphone state and audio menus.
Local preview is mirrored; all video elements stay silent. Camera-off restores
the portrait immediately. Camera errors stay visible without closing audio.

Screen sharing has an explicit share/stop control in the same footer and sidebar
cards. A pending picker can be cancelled locally; its eventual result is discarded.
Screen occupies a separate tile alongside camera, preserving the whole image with
no mirroring. Its label identifies the presenter. Stopping removes the tile and
its last frame. Change the shared window by stopping and sharing again. Errors stay
beside the controls and preserve camera/audio.
Unread badges remain passive while backend-triggered snapshots and mark-read
commands continue. Internal retrieval status is not displayed; explicit
mark-as-read actions retain their own pending and failure feedback.

## Community lounge identity

Use a compact content-first workspace. Home shows only guidance toward the
sidebar, whose 48 px portraits provide server selection. Do not repeat the
server catalog or creation actions in main content.
Server identity stays in the channel sidebar with its management entry, and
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

Registration has a dedicated energy interaction. Its left-to-right violet fill
tracks the existing Shared validation; only a valid form enables Crear cuenta.
The ready button glows mint-cyan and compresses once on submission. A failed
request keeps the entered data, safe error and glow, but requires an actual field
change before another attempt. The existing transport still owns uncertain-504
recovery. A root-owned 2,800 ms success effect builds a bright mint core, emits staggered
beams and particles, and expands twin shock rings into a screen-covering wave.
At 1,600 ms it reveals the normal authenticated destination under full coverage,
then fades slowly into the dashboard. Bloom is layered and particles decelerate;
the effect runs once, without repeated flashes.
Session activation does not wait for animation. Navigation uses bounded timers,
not CSS completion events; reduced motion skips the effect and delay entirely.
The overlay blocks pointer/keyboard interaction and is announced as success.

A direct registration-to-dashboard arrival adds a one-time assembly. Navigation
still occurs at 1,600 ms; assembly starts at 2,400 ms during the last 400 ms of
the explosion fade and finishes at 3,400 ms. Navigation appears first, followed
by the instruction surface at +120 ms, its heading at +260 ms and guidance at
+420 ms. Server loading, empty and error feedback stays in the rail. Opacity, small scale
and translation preserve layout and existing data owners. Controls stay inert
until completion, then focus moves to the dashboard heading. Pending invitations,
ordinary login and later dashboard visits retain their existing presentation.
Reduced motion skips both sequences; changing it or leaving the route cancels
pending presentation work. Generic entrances do not restart when assembly ends.

`src/motion.css` owns 160 ms control feedback, 300 ms surface entrances and 320 ms native-dialog drawer transitions with a decelerating cubic-bezier curve. Hover effects use fine-pointer media queries; active controls compress gently. Message arrivals fade without shifting their measured position. Dialog dismissal retains native focus/Escape behavior. `prefers-reduced-motion` disables decorative movement, delays and transitions immediately. Do not add continuous idle animations, animate layout dimensions, or rekey feature owners to replay motion.

## Channel topic visibility

Text and voice channel headers display the topic from the existing authorized
server snapshot. Empty topics add no placeholder. Topic text wraps without
truncation and retains line breaks; editing presentation does not replace the
message connection or voice attempt.

The account footer uses the own-profile photo with the existing user-outline
fallback for missing or failed images. A successful profile save refreshes account
presentation even when only the avatar changes, without replacing workspace owners.
