# Design system and accessibility

This page states which design system the Web and Android clients in this
repository use, the rationale the repository records for it, and the measured
contrast and text sizes of that system. It covers `apps/web` and `apps/mobile`
only. Written on 2026-12-04 against the token values in
`packages/shared/src/design/tokens.ts`.

## The system in use

Both clients use one custom token set called "Neon Dusk", defined in
[`packages/shared/src/design/tokens.ts`](../../packages/shared/src/design/tokens.ts).
Neither client depends on a third-party component library: the only third-party
runtime dependencies of the Web package are `react`, `react-dom` and `motion`,
and the Android package has no UI-kit dependency (it uses React Native with `react-native-reanimated`,
`react-native-gesture-handler` and `react-native-svg`). Controls are written in
the repository on top of the tokens.

| Token group  | Content                                                                                             |
| ------------ | --------------------------------------------------------------------------------------------------- |
| `themes`     | `dark` and `light`: four surfaces, `border`, four text colours, `onAccent`, `scrim`                 |
| `palette`    | accent gradient stops, flat `accent`, `success`, `warning`, `danger`, `info`, four presence colours |
| `spacing`    | 4-unit grid from `xxs` (2) to `xxl` (32)                                                            |
| `radius`     | `sm` 4, `md` 8, `lg` 12, `squircle` 14, `pill`                                                      |
| `typography` | Manrope and JetBrains Mono; base 13 px on Web and 14 on Android; a five-step scale                  |
| `layout`     | rail, sidebar, panel, top-bar and row sizes; avatar sizes                                           |
| `motion`     | four durations, three easings, three springs                                                        |

| Layer             | Web (`apps/web/src/design`)                                   | Android (`apps/mobile/src/design`)                        |
| ----------------- | ------------------------------------------------------------- | --------------------------------------------------------- |
| Token binding     | `theme.ts`: `applyTheme` writes CSS custom properties         | `theme.tsx`: `ThemeProvider` and `useTheme()`             |
| Primitives        | `primitives.tsx`, `overlays.tsx` and their stylesheets        | `primitives.tsx`, `Sheet.tsx`, `text.tsx`                 |
| Icons             | `icons.tsx`, an in-repository SVG set                         | `icons.tsx`, the same names drawn with `react-native-svg` |
| Motion presets    | `motion.ts`                                                   | Reanimated with the shared spring and duration tokens     |
| Default and theme | dark by default; the choice is stored under `discordia.theme` | dark by default; the choice is stored in SecureStore      |

The per-client descriptions of layout, primitives, motion and input are
[Web design](../../apps/web/docs/design.md) and
[Android design](../../apps/mobile/docs/design.md).

## Recorded rationale

The repository records these reasons, and no others:

- **One source for both clients.** The header of `tokens.ts` calls the module
  "the single source of the visual language shared by Web and Android" and says
  that changing a value changes both clients, "which is the point: the art style
  must not drift".
- **Plain data, no platform imports.** The same header explains that the module
  is plain data so that each platform binds it to its own styling system without
  Shared importing React DOM or React Native. This follows the repository rule
  that Shared must not import platform code ([README](../../README.md), "Shared
  logic and platform UI").
- **Drift is prevented by construction.** Web stylesheets only read `var(--…)`
  properties ([Web design](../../apps/web/docs/design.md), "Tokens"); Android
  components build styles from `useTheme()` values and must not write a literal
  that a token names ([Android design](../../apps/mobile/docs/design.md),
  "Tokens").
- **Only the interaction model differs.** Web uses mouse and keyboard; Android
  uses panes, tabs, sheets and long press (both design documents).
- **No icon or font service dependency.** Icons are an in-repository SVG set and
  the two typefaces are bundled with their Open Font License files (both design
  documents).

The repository holds no ADR or other record of the options that were compared
before adopting a custom token set (for example an existing component library),
nor of who took the decision. That part of the rationale needs the project owner.

## Contrast

### Method

Ratios are WCAG 2.1 contrast ratios, `(L1 + 0.05) / (L2 + 0.05)` over relative
luminance, computed from the hexadecimal values in `tokens.ts` with a throwaway
script (not committed). Level AA (success criterion 1.4.3) requires 4.5:1 for
text and 3:1 for large text, meaning at least 24 px, or at least 18.66 px when
bold. Markers:

- no marker: at least 4.5:1, meets AA at any size;
- **(L)**: 3.0:1 to 4.49:1, meets AA only for large text;
- **(F)**: below 3.0:1, fails AA at any size.

Pairs were collected by reading every colour declaration in the Web stylesheets
under `apps/web/src` and every `colors.*` reference under `apps/mobile/src`. No
token was changed.

### Text tokens on the four surfaces

`surface0` is the rail, dock, menus and inputs; `surface1` the sidebar, drawers,
modals and cards; `surface2` the conversation pane; `surface3` raised or selected
elements.

| Foreground   | Dark s0  | Dark s1  | Dark s2  | Dark s3  | Light s0 | Light s1 | Light s2 | Light s3 |
| ------------ | -------- | -------- | -------- | -------- | -------- | -------- | -------- | -------- |
| `textStrong` | 17.58    | 16.43    | 15.08    | 13.28    | 14.87    | 16.26    | 18.52    | 16.86    |
| `text`       | 13.45    | 12.57    | 11.54    | 10.16    | 10.83    | 11.84    | 13.49    | 12.28    |
| `textMuted`  | 7.36     | 6.87     | 6.31     | 5.55     | 4.99     | 5.45     | 6.21     | 5.66     |
| `textFaint`  | 3.96 (L) | 3.70 (L) | 3.40 (L) | 2.99 (F) | 2.55 (F) | 2.78 (F) | 3.17 (L) | 2.89 (F) |
| `accent`     | 5.53     | 5.16     | 4.74     | 4.17 (L) | 2.78 (F) | 3.04 (L) | 3.46 (L) | 3.15 (L) |
| `danger`     | 6.44     | 6.02     | 5.52     | 4.86     | 2.39 (F) | 2.61 (F) | 2.97 (F) | 2.71 (F) |
| `success`    | 10.83    | 10.12    | 9.29     | 8.18     | 1.42 (F) | 1.55 (F) | 1.77 (F) | 1.61 (F) |

`warning` and `info` are not used as text colours in either client; `warning`
appears as a dot and as a background tint, and `info` is unused.

Where each foreground is used (examples, not an exhaustive list):

| Foreground   | Web                                                                                                                                                    | Android                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `textStrong` | s0 `.ui-toast`, inputs; s1 `.channel-list__title`, `.ui-modal__title`; s2 `.shell__topbar h1`, `.message__author`; s3 `.ui-tooltip`                    | s0 `Field` input; s1 admin rows (`adminKit.tsx`); s2 sheet title (`Sheet.tsx`), message author; s3 selected `SheetAction`                       |
| `text`       | s0 `.ui-menu__item`; s1 `.attachment-file`; s2 `.message__text`; s3 `.ui-button--ghost`, `.reaction`                                                   | s2 message body (`MessageContent.tsx`); s3 ghost `Button`, attachment chips (`Composer.tsx`)                                                    |
| `textMuted`  | s0 `.ui-segmented button`, `.ui-toast__close`; s1 `.channel-row`, `.ui-modal__hint`; s2 `.shell__topic`, `.admin-hint`; s3 `.word-chips button`        | s0 tab-bar labels (`Workspace.tsx`); s1 channel rows (`Drawer.tsx`), `SheetAction` detail; field labels (`primitives.tsx`)                      |
| `textFaint`  | s0 `.dock__identity span`; s1 `.channel-group__header`, `.admin__nav h2`; s2 `.conversation__day`, `.message__header time`; s3 selected `.people-role` | s0 input placeholders (`primitives.tsx`, `Composer.tsx`); s1 category headers (`Drawer.tsx`); s2 day divider and timestamps (`MessageList.tsx`) |
| `accent`     | links (`a`, `.auth__link`), `.ui-icon-button.is-active`                                                                                                | `LinkText`, selected tab label (`Workspace.tsx`), mention on s3 (`MessageContent.tsx`)                                                          |
| `danger`     | s0 `.ui-menu__item.is-danger`; s1 `.ui-modal__error`, `.admin__tab.is-danger`; s2 `.admin-error`, `.message__error`; `.ui-field__error`                | `Field` error, composer error on s1 (`Composer.tsx`), danger `SheetAction`                                                                      |
| `success`    | `.settings__saved`, `.voice-dock__label strong`, `.rail-item__glyph--create` (icon)                                                                    | the "add server" icon on s2 (`Drawer.tsx`)                                                                                                      |

### White text on fills

`onAccent` and the literal `#fff` are both white. These fills are the same in
both themes.

| Fill                               | Ratio        | Where                                                                                                                     |
| ---------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `accentStart` `#7C5CFF`            | 4.35 (L)     | start of the Web gradient; flat fill of the Android primary `Button`                                                      |
| `accentMid` `#E052C8`              | 3.38 (L)     | middle stop of the Web gradient                                                                                           |
| `accentEnd` `#FF7A59`              | 2.57 (F)     | end of the Web gradient                                                                                                   |
| accent gradient, whole length      | 2.57 to 4.35 | Web `.ui-button--primary`, `.rail-item__glyph--home`                                                                      |
| `accent` `#8F73FF`                 | 3.46 (L)     | Web `.ui-menu__item:hover`, `.conversation__jump`, active `.composer__popup` item; Android selected chip (`adminKit.tsx`) |
| `danger` `#FF5C7A`                 | 2.97 (F)     | Web `.ui-button--danger`, `.ui-badge`, danger menu hover; Android danger `Button` and `Badge`                             |
| avatar fallback `hsl(hue 62% 46%)` | 1.98 to 9.45 | initials in the Web and Android `Avatar`; the hue is derived from the name                                                |

For the avatar fallback, 171 of the 360 possible hues reach 4.5:1 and 208 reach
3:1; the lowest ratio is at hue 60 (yellow) and the highest at hue 240 (blue).
Initials are bold at 0.4 times the avatar size, so they count as large text only
in avatars of 47 units or more (18.66 / 0.4).

### Tinted and translucent backgrounds (Web)

These backgrounds are `color-mix` results or a reduced opacity, composited here
over the surface they sit on.

| Element                     | Pair                                          | Dark     | Light    |
| --------------------------- | --------------------------------------------- | -------- | -------- |
| `.conversation__status`     | `textMuted` on `warning` 14% over `surface2`  | 4.55     | 5.85     |
| `.general-notice`           | `text` on `warning` 14% over `surface1`       | 9.20     | 11.31    |
| `.status`                   | `textStrong` on `warning` 16% over `surface1` | 11.40    | 15.43    |
| `.status--maintenance`      | `textStrong` on `accent` 16% over `surface1`  | 13.33    | 13.86    |
| `.invite-link code`         | `textStrong` on `accent` 12% over `surface1`  | 14.14    | 14.44    |
| `.voice-dock__label strong` | `success` on `success` 10% over `surface0`    | 9.17     | 1.36 (F) |
| `.voice-dock__label span`   | `textMuted` on `success` 10% over `surface0`  | 6.23     | 4.77     |
| `.reaction.is-mine`         | `text` on `accent` 22% over `surface3`        | 7.50     | 9.79     |
| `.message__mention`         | `textStrong` on `accent` 30% over `surface2`  | 9.72     | 13.27    |
| `.channel-row.is-muted`     | `textMuted` at opacity 0.55 over `surface1`   | 2.96 (F) | 2.26 (F) |

Not computed, because the background is not a token: text over the blurred
gradient behind the sign-in card, captions over video (`.call-tile figcaption`),
and disabled controls (opacity 0.45 to 0.55, which criterion 1.4.3 exempts).

### Presence dots (non-text)

Criterion 1.4.11 asks 3:1 for graphical objects that carry meaning. Whether the
dots also differ by shape was not assessed here.

| Dot                          | Dark, s0 to s3 | Light, s0 to s3 |
| ---------------------------- | -------------- | --------------- |
| `presenceOnline` (`success`) | 8.18 to 10.83  | 1.42 to 1.77    |
| `presenceIdle` (`warning`)   | 9.40 to 12.44  | 1.24 to 1.54    |
| `presenceBusy` (`danger`)    | 4.86 to 6.44   | 2.39 to 2.97    |
| `presenceOffline`            | 2.99 to 3.96   | 3.88 to 4.83    |

### Pairs below AA

Every use listed here is body-sized text, so 4.5:1 applies.

| Text                                        | Pair                                  | Dark         | Light        |
| ------------------------------------------- | ------------------------------------- | ------------ | ------------ |
| Category labels                             | `textFaint` on `surface1`             | 3.70         | 2.78         |
| User dock email (Web), input placeholders   | `textFaint` on `surface0`             | 3.96         | 2.55         |
| Date divider, message timestamps, "editado" | `textFaint` on `surface2`             | 3.40         | 3.17         |
| Muted channel rows (Web)                    | `textMuted` at 0.55 on `surface1`     | 2.96         | 2.26         |
| Inline errors, danger menu items            | `danger` on `surface0` to `surface2`  | meets AA     | 2.39 to 2.97 |
| Links, active icon buttons, selected tab    | `accent` on `surface0` to `surface2`  | meets AA     | 2.78 to 3.46 |
| Mentions (Android)                          | `accent` on `surface3`                | 4.17         | 3.15         |
| "Saved" notice, voice dock title            | `success` on the surfaces             | meets AA     | 1.36 to 1.77 |
| Primary button label                        | white on the accent gradient or start | 2.57 to 4.35 | 2.57 to 4.35 |
| Highlighted menu and list items             | white on `accent`                     | 3.46         | 3.46         |
| Danger button label, unread badge           | white on `danger`                     | 2.97         | 2.97         |
| Avatar initials                             | white on the hue-derived fill         | 1.98 to 9.45 | 1.98 to 9.45 |

The `textStrong`, `text` and `textMuted` tokens meet AA on every surface in both
themes. The 2026-12-03 requirements audit measured the deployed Web build and
reported 3.7 / 2.8 for category labels, 4.0 / 2.6 for the dock email, 3.4 / 3.2
for the date divider and timestamps and 3.0 for red inline errors in the light
theme; the values above agree with it. Raising these pairs is tracked as audit
package WP-44 and is not part of this document.

## Text sizes

The reference minimum is 12 (px on Web, sp on Android), the value WP-44 sets as
its target. WCAG itself defines no minimum size.

### Web

The base is `typography.webBase`, 13 px, applied to `body` as
`--font-size-base`. Other sizes are `em` multiples in the stylesheets; the pixel
values assume the 13 px base as the parent size.

| Declared     | Size        | Examples                                                                                                                              | Against 12 px |
| ------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `0.75em`     | 9.75 px     | `.message__gutter time`                                                                                                               | below         |
| `10px`       | 10 px       | `.ui-badge`                                                                                                                           | below         |
| `0.8em`      | 10.4 px     | `.channel-group__header`, `.message__header time`, `.admin__nav h2`, `.profile__heading`                                              | below         |
| `0.85em`     | 11.05 px    | `.ui-field label`, `.ui-field__error`, `.ui-tooltip`, `.conversation__day`, `.dock__identity span`                                    | below         |
| `0.9em`      | 11.7 px     | `.reaction`, `.search__meta`, `.status__meta`, `.settings__saved`, `.channel-row__voices li`                                          | below         |
| base         | 13 px       | body text, messages, rows, buttons                                                                                                    | meets         |
| `1.1em`      | 14.3 px     | `.shell__topbar h1`, `.channel-list__title`, `.admin__header h1`                                                                      | meets         |
| `1.4em`      | 18.2 px     | `.ui-modal__title`                                                                                                                    | meets         |
| `1.5em`      | 19.5 px     | `.empty-state h2`                                                                                                                     | meets         |
| `1.9em`      | 24.7 px     | `.metric-card__value`                                                                                                                 | meets         |
| `2em`        | 26 px       | `.auth__brand h1`                                                                                                                     | meets         |
| `size × 0.4` | from 9.6 px | avatar initials; the smallest avatar passed in source is 24 px (`PeoplePanel.tsx`), and avatars under 30 px give initials under 12 px | mixed         |

### Android

The base is `typography.nativeBase`, 14. `useTheme().fontSize(step)` returns
`Math.round(14 × scale)`.

| Source                        | Scale | Size              | Examples                                                                                                                | Against 12 sp       |
| ----------------------------- | ----- | ----------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------- |
| literal in `primitives.tsx`   | —     | 11                | `Badge` count                                                                                                           | below               |
| `caption`                     | 0.85  | 12 (11.9 rounded) | field labels and errors, category headers, timestamps, tab-bar labels                                                   | meets, at the limit |
| `body`, and text with no size | 1     | 14                | messages, channel rows, buttons                                                                                         | meets               |
| `title`                       | 1.15  | 16 (16.1 rounded) | sheet and pane titles                                                                                                   | meets               |
| `heading`                     | 1.5   | 21                | metric values (`MetricsSection.tsx`), account header (`AccountTab.tsx`)                                                 | meets               |
| `display`                     | 2.1   | 29 (29.4 rounded) | sign-in title (`AuthScreen.tsx`), call overlay (`CallOverlay.tsx`)                                                      | meets               |
| `size × 0.4`                  | —     | from 8            | avatar initials; the smallest avatar passed in source is 20 (`Drawer.tsx`), and avatars under 30 give initials under 12 | mixed               |

Text that sets no size uses React Native's default of 14. The audit describes
the Android caption as "about 11.9 sp"; the source rounds it to 12.

## Prototypes

No prototype or mockup file is tracked at this commit. Two PDF mockups,
`apps/web/docs/maqueta web.pdf` and `apps/mobile/docs/maqueta mobile.pdf`, were
committed on 2026-09-16 and deleted by the DIS-395 rebuild commit `1b433364`.
They remain in the Git history and describe the interface before that rebuild.
Restoring them, or supplying prototypes of the current interface, is a decision
for the project owner.
