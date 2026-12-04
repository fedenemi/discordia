# Android design

The art direction is "Neon Dusk", shared with Web: dark indigo-charcoal
surfaces, a violet → magenta → coral accent, squircle avatars, dense rows and
spring motion. The interaction model is touch: panes, tabs, sheets and
long-press instead of columns, hover and right click.

## Tokens

`packages/shared/src/design/tokens.ts` is the single source (`themes`,
`palette`, `spacing`, `radius`, `typography`, `layout`, `motion`).

`design/theme.tsx` binds it for React Native:

- `ThemeProvider` holds the theme name. It starts dark; the choice is saved in
  SecureStore under `discordia.theme` and read synchronously on start, so the
  first frame already has the right colours.
- `useTheme()` returns `{ name, colors, spacing, radius, layout, motion,
fontSize(step), toggle }`. `colors` merges the theme's surfaces and text with
  the palette.

Components build styles from `useTheme()` values. Do not write a colour,
spacing, radius or duration literal that a token names. Type starts from
`typography.nativeBase` (14) and rows from `layout.nativeRowHeight` (40), larger
than Web for touch.

Text uses Manrope. The `expo-font` config plugin in `app.json` registers the
five static weights in `assets/fonts` (400–800, SIL Open Font License in
`OFL.txt`) as one native family, so the ordinary `fontWeight` style selects the
file and nothing is loaded at run time. React Native has no inherited font:
import `Text` and `TextInput` from `design/text.tsx`, never from
`react-native`. A build made without the plugin (no prebuild) shows the system
font. JetBrains Mono (regular only, licence in `OFL-JetBrainsMono.txt`) is
registered the same way for codes and links read character by character: pass
`monoFamily` from `design/text.tsx` as the `fontFamily`.

Icons come from `design/icons.tsx`: `<Icon name size color />` draws 20×20
stroke paths with `react-native-svg`, using the same names and paths as the Web
set plus a few touch-only ones. Do not use a text glyph or an emoji as an icon;
emoji are for reactions and user content. An icon is decorative, so the
control around it carries the accessibility label.

## Logo

`design/Logo.tsx` draws the shared `brandMark` (a white speech bubble with a sideways
":D" smiley on the accent-gradient squircle) on the auth screen. The launcher,
adaptive-icon layers, notification icon and splash image in `assets/images` are
PNG exports of the same geometry: the adaptive foreground and monochrome layers
keep the mark inside the 66 dp safe zone, and the background layer carries the
gradient. Re-export them whenever `brandMark` changes.

## Layout

```text
┌ status banner (only during an incident)
│ active tab
│   Servidores: [ drawer | centre | right pane ]  (PaneDeck)
│   Mensajes:   list → conversation
│   Notificaciones: history list
│   Vos:        account sections
└ tab bar · toast host above it · call layer and sheets above everything
```

- **Panes** (`shell/PaneDeck.tsx`, `shell/paneMath.ts`): the drawer takes 0.86
  of the width and holds the server rail and channel list; the centre is the
  text conversation or the voice room; the right pane is search. Geometry and
  settling are pure functions so they can be tested.
- **Tabs** (`shell/navigation.tsx`): four destinations.
- **Sheets** (`design/Sheet.tsx`): a bottom sheet in a native modal, used for
  every menu, form and confirmation. `SheetAction` is the row primitive.
- **Administration** is a full-screen modal with a back stack.

## Primitives

`design/primitives.tsx`: `PressableScale` (press feedback), `Button` (primary,
ghost, danger), `Field`, `LinkText`, `Avatar` (initials fallback, presence dot),
`Skeleton`, `Badge`, `ToggleRow`.

## Gestures

| Gesture                        | Effect                                                                            |
| ------------------------------ | --------------------------------------------------------------------------------- |
| Horizontal swipe in Servidores | Move between drawer, centre and right pane; a fling above 600 px/s moves one pane |
| Long press on a server         | Server action sheet                                                               |
| Long press on a channel        | Channel action sheet                                                              |
| Long press on a message        | Message action sheet (edit, copy, report, delete)                                 |
| Drag a sheet header down       | Dismiss the sheet                                                                 |
| Tap the scrim                  | Dismiss the sheet                                                                 |
| Pull down in Notificaciones    | Refresh the history                                                               |
| Android back                   | Close the top sheet, return to the centre pane, or go up one administration level |

Haptics go through `haptic(cue)` in `platform/haptics.ts` (`expo-haptics`),
which swallows every failure. Cues are deliberately few: a long press that
opens a sheet (inside `PressableScale`), toggling a reaction, a channel reorder
step, and live audio starting or stopping (voice room joined or left, call
connected or ended).

## Motion

Motion uses Reanimated with the shared spring and duration tokens: pane
settling, sheet entrance and drag, press scale, row entrances, badge and
reaction changes, the speaking ring and the incoming-call pulse.

Reduced motion is read with Reanimated's `useReducedMotion()` in the primitives,
`Sheet`, `PaneDeck`, and the animated feature surfaces (messages, directs,
notifications, voice room, calls, metrics, administration frame); with it on,
transitions settle without animation. Some `FadeInDown` row entrances inside
administration sections do not check it explicitly.

## Language

All interface text is Spanish (es-AR, "vos"). Error text comes from the shared
package and is shown as is.
