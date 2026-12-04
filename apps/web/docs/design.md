# Web design

The art direction is called "Neon Dusk": dark indigo-charcoal surfaces, a
violet → magenta → coral accent gradient, squircle avatars, dense rows and
spring motion. It is shared with Android through one token module; only the
interaction model differs (mouse and keyboard here, touch there).

## Tokens

`packages/shared/src/design/tokens.ts` is the single source: `themes` (dark and
light surface/text colours), `palette` (accent stops and semantic colours),
`spacing`, `radius`, `typography`, `layout` and `motion`. It is plain data with
no platform imports.

`design/theme.ts` binds it to CSS custom properties on the document root with
`applyTheme(name)`:

| Token group   | Custom property                                                       |
| ------------- | --------------------------------------------------------------------- |
| theme colours | `--surface0`…`--surface3`, `--text-*`                                 |
| palette       | `--accent`, `--accent-start`, `--danger`…                             |
| spacing       | `--space-xs`…                                                         |
| radius        | `--radius-sm`…                                                        |
| layout        | `--rail-width`, `--web-row-height`…                                   |
| motion        | `--duration-*`, `--ease-*`                                            |
| derived       | `--accent-gradient`, `--font-sans`, `--font-mono`, `--font-size-base` |

Stylesheets only read `var(--…)`, so the Web client cannot drift from Android.
Camel-case token keys become kebab-case; digits are left attached
(`surface0` → `--surface0`). Switching theme is one synchronous write with no
re-render. The choice is stored under `discordia.theme` and defaults to dark.

Manrope is bundled as two variable woff2 subsets (Latin and Latin Extended,
weights 200–800) in `public/fonts`, declared in `design/global.css` with
`font-display: swap` and served from the app's own origin; its licence is
`public/fonts/OFL.txt`. JetBrains Mono (`--font-mono`, for codes and links read
character by character) is bundled the same way, weights 100–800, with its
licence in `public/fonts/OFL-JetBrainsMono.txt`; the browser downloads it only
on a page that shows such text.

## Logo

The brand mark is a white speech bubble with a sideways ":D" smiley (stacked
eyes and an upright "D" mouth holding a small "D") on the accent-gradient squircle. Its geometry is `brandMark` in the shared token
module; `design/Logo.tsx` draws it on the auth card, the startup splash, the
Home rail entry and the Home welcome state. `public/favicon.svg` and
`public/apple-touch-icon.png` are exports of the same geometry, so redraw them
whenever `brandMark` changes.

## Layout

`shell/Shell.tsx` is a four-column frame:

```text
server rail | channel sidebar (resizable) | conversation | right panel (optional)
                 └ voice strip + user dock at the bottom
```

- The rail is 56 px wide with one entry per server, Home on top and "add" at
  the end. The selection pill is a shared-layout element that slides between
  entries.
- The sidebar is resizable by pointer drag or the arrow keys on the separator
  (clamped by `layout.sidebarMinWidth`/`MaxWidth`, stored under
  `discordia.sidebarWidth`).
- The right panel slides in and currently hosts server-wide message search.
- The platform-status banner sits above the frame only while an incident is
  active.

Density: 32 px rows (`--web-row-height`), a 40 px top bar, 13 px base type, and
grouped message bursts (consecutive messages by one author within seven minutes
share one header).

## Primitives

`design/primitives.tsx`: `Button` (primary gradient, ghost, danger; `busy`),
`IconButton` (label doubles as tooltip and accessible name), `Field` (label,
inline error announced with `role="alert"`), `Tooltip` (decorative, the wrapped
control carries the name), `Avatar` (squircle, initials fallback, presence dot),
`Skeleton`, `Badge`, `MentionBadge`, `Segmented`.

`design/overlays.tsx`: `Modal` (Escape on the window, scrim click, focus returns
to the opener), `Menu` (context menu at pointer or element coordinates, arrow
keys, kept inside the viewport), `ToastHost` (one toast at a time from the shared
queue; successes expire, errors stay until dismissed).

`design/icons.tsx` is an in-repo SVG set drawn with `currentColor`; there is no
icon dependency.

## Motion

Motion uses the `motion` package with presets in `design/motion.ts`:

- `spring(name)` — the shared `snappy`, `smooth` and `bouncy` springs.
- `riseIn` — rows, messages and cards entering from slightly below.
- `popIn` — menus, tooltips, modals.
- `stagger` — a parent revealing children in sequence.

Where it is used: selection pills and channel highlight (shared layout),
category collapse, panel slide, message enter, reaction pop and count change,
badge pop, toast swap, dialog and menu pop, the auth card and view cross-fade,
the registration readiness bar, the speaking ring, the incoming-call pulse and
the status banner.

Reduced motion is honoured in two places, and both are needed:

- `MotionConfig reducedMotion="user"` at the app root covers Motion components.
- A `prefers-reduced-motion` rule in `design/global.css` collapses CSS
  animations and transitions.

## Keyboard and pointer

| Input                    | Effect                                                       |
| ------------------------ | ------------------------------------------------------------ |
| `Ctrl+K`                 | Quick switcher (servers and the open server's channels)      |
| `Alt+↑` / `Alt+↓`        | Previous / next channel                                      |
| `Ctrl+Alt+↑` / `↓`       | Previous / next server (Home is the first stop)              |
| `Shift+Esc`              | Mark everything as read                                      |
| `Ctrl+F`                 | Server message search                                        |
| `Ctrl+Shift+M`           | Toggle the microphone while in a voice room                  |
| `Enter` / `Shift+Enter`  | Send / new line in a composer                                |
| `↑` in an empty composer | Edit your last message                                       |
| `Esc`                    | Close a dialog or menu, cancel an edit                       |
| Right click              | Context menu on a server title, channel, category or message |
| Drag                     | Reorder channels; drop on a category header appends          |
| Paste / drop files       | Attach to the channel composer                               |

`Ctrl` also accepts `Cmd`. Every drag action has a menu equivalent ("Mover
arriba", "Mover abajo", "Mover a …") so reordering works from the keyboard.

## Language

All interface text is Spanish (es-AR, "vos"). Error text comes from the shared
package and is shown as is.
