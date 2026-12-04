# Backoffice design system

This document records what the Backoffice interface uses today, read from source at
commit `33d4624`. It describes the current state; it does not propose a redesign.

## Summary

The Backoffice does not follow a published design system (Material Design, Apple HIG or
similar) and does not use the "Neon Dusk" tokens shared by the Web and Android clients.
It has its own small, hand-written, monochrome dark stylesheet with system fonts and
English text.

That separation is a recorded decision: [ADR 0001](../adr/0001-browser-staff-session.md)
keeps a separate monochrome admin theme so that theme changes in the public clients do not
restyle staff controls, and [Architecture](../architecture.md) states that the Backoffice
styles are independent of the public clients. The ADR gives that one reason. It does not
compare the choice against adopting the shared tokens or a published design system; no
other document in this repository does either.

## What the interface is built from

| Aspect            | Current state                                                                                                                                                                                 |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Styling           | Six hand-written CSS files: `src/styles/global.css` and one per feature (`investigations`, `metrics`, `platformStatus`, `servers`, `users`). No inline `style` attributes.                    |
| Libraries         | None for UI. Runtime dependencies in `package.json` are `react`, `react-dom` and `react-router-dom`. No component library, CSS framework, CSS-in-JS, icon set or bundled font.                |
| Tokens            | None. Colours, sizes and spacing are literals in each rule. The only two `var()` uses (`--border`, `--border-color`) name custom properties that are never defined, so their fallbacks apply. |
| Colour scheme     | Dark only: `color-scheme: dark` on `:root`. There is no `prefers-color-scheme` query, no light theme and no theme switch.                                                                     |
| Motion            | No `transition` or `animation` is declared.                                                                                                                                                   |
| Responsive layout | `body` has `min-width: 320px`. Breakpoints: `max-width: 640px` (navigation moves above the content, tighter padding) and `max-width: 900px` (metric cards and period form in one column).     |
| Language          | Interface text is English and `index.html` declares `lang="en"`. Its `<meta name="description">` is the one Spanish string.                                                                   |

The README's structure listing describes `src/styles/` as "Global styles and tokens"; the
folder contains only `global.css`.

### Typography

- Text: `-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`, the platform's
  interface font where one of the named families exists, otherwise the browser's default
  sans-serif. No font file is shipped.
- Identifiers: `.evidence-id` uses `ui-monospace, SFMono-Regular, Menlo, monospace`;
  unstyled `<code>` uses the browser's `monospace`.
- Root size is `14px`. Every `font-size` is declared in `px`, so text follows page zoom
  but not the browser's default font-size preference.
- Weights in use: 300 (decorative divider), 400, 500, 550 (`h1`), 600 and the browser's
  bold (700) for `strong` and for `h3` elements without a weight of their own.

### Colour

All values are greys except a red-tinted error message and an amber "pending" report
status.

| Role                         | Values                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------ |
| Page background              | `#090909`                                                                                  |
| Header and navigation        | `#0b0b0b`                                                                                  |
| Cards, inputs, selects       | `#111`                                                                                     |
| Active navigation item       | `#191919`                                                                                  |
| Secondary button hover       | `#1b1b1b`                                                                                  |
| Default button               | `#ededed`, hover `#d6d6d6`, text `#111`, border `#e6e6e6`                                  |
| Text                         | `#ededed` (body), `#ddd`, `#ccc`, `#aaa`, `#999`, `#929292`, `#888`, `#777`, `#444`        |
| Error message                | text `#e7aeae` on `#1a1111`, border `#593333`                                              |
| Pending report status        | `#e7c27a`                                                                                  |
| Borders and hairlines        | `#242424`, `#292929`, `#2b2b2b`, `#333`, `#444`, `#555` (hover), `#777`, `#999` (focus)    |
| Focus outline                | `2px solid #ddd`, offset `3px`, on `button`, `input`, `a` and the user-search `select`     |
| Links outside the navigation | Not set by any rule: the browser's default link colours for a dark colour scheme are used. |

### Shape, spacing and controls

- Corner radius: `4px` (buttons, inputs, navigation links, error messages, tags), `6px`
  (cards, incident form fields, the graph frame) and `10px` (incident cards).
- Spacing uses literal `px` values per rule, with no shared scale. `.server-deletion` is
  the only block that uses `rem` (resolved against the 14 px root).
- Minimum control heights: default button `38px`, `.secondary-button` `32px`, text input
  and user-search select `40px`.
- Layout: a `64px` header, a `208px` navigation column and content up to `1200px` wide.

### Components

The reusable pieces are CSS classes and two React components in `src/components/ui`
(`BackofficeHeader`, `AdministrationLayout`):

- Buttons: the element default (light fill) and `.secondary-button` (outlined). There is
  no destructive variant: the **Delete** and **Suspend** row actions use
  `.secondary-button`, and **Confirm deletion** uses the default button.
- `.error-message` for alerts, `.description` for secondary text.
- Tables per feature (`.server-table`, `.users-table`, `.dossier-table`), cards
  (`.metric-card`, `.dossier-section`, `.incident-card`) and `.dossier-tag`.
- Three class names are referenced by components but have no rule: `primary-button`
  (renders as the default button), `live-reconnecting` and `dossier-error`.
- Checkboxes, the date picker, select menus and the focus ring of `textarea`, of the
  incident form's `select` and of the scrollable user table are drawn by the browser.

## Comparison with the Web and Android clients

The public clients are described in `discordia-app` (`apps/web/docs/design.md`,
`apps/mobile/docs/design.md`) and take every value from
`packages/shared/src/design/tokens.ts`. The Backoffice has no dependency on that
repository or on its `@discordia/shared` package.

| Aspect     | Web and Android (`discordia-app`)                                            | Backoffice                                  |
| ---------- | ---------------------------------------------------------------------------- | ------------------------------------------- |
| Source     | One token module bound to CSS custom properties (Web) and a theme (Android)  | Literal values in six CSS files             |
| Typeface   | Manrope, with JetBrains Mono for codes; both bundled                         | System interface font; browser monospace    |
| Base size  | 13 px on Web, 14 sp on Android                                               | 14 px                                       |
| Themes     | Dark and light, user-selectable, dark by default                             | Dark only                                   |
| Surfaces   | Indigo-charcoal (`#0E0F14` to `#252938` in the dark theme)                   | Neutral near-black (`#090909` to `#191919`) |
| Accent     | Violet to magenta to coral gradient; semantic success, warning, danger, info | None; white default button, greys           |
| Shape      | Radius scale 4, 8, 12, squircle 14, pill                                     | 4, 6 and 10 px                              |
| Spacing    | 4-unit scale (2 to 32)                                                       | Literal values, no scale                    |
| Motion     | Shared springs and durations, reduced-motion handling                        | None                                        |
| Components | Primitives per platform (`Button`, `Field`, `Avatar`, `Badge`, `Skeleton`)   | Native elements styled by class             |
| Language   | Spanish (es-AR, "vos")                                                       | English                                     |

## Accessibility

### Method

- Contrast is the WCAG 2.x ratio `(L1 + 0.05) / (L2 + 0.05)` over sRGB relative
  luminance, rounded to two decimals.
- Colours, sizes and weights are computed styles read in headless Chrome 158 on Windows
  (2026-12-04) from a static page that loads the six stylesheets at commit `33d4624` and
  reproduces the element nesting of the components. The background of each text is the
  nearest painted ancestor background. The running application was not measured.
- Disabled controls use `opacity: 0.5`; their values are composited over the background
  behind them before the ratio is computed.
- AA thresholds: 4.5:1 for text; 3:1 for large text (at least 24 px, or 18.66 px bold);
  3:1 for the boundaries and states of interface components (WCAG 1.4.11).
- Two colours come from the browser, not from the stylesheets: links and the input
  placeholder. Their rows are valid for Chrome 158 only. The visited-link rows use the
  `VisitedText` system colour that Chrome reports, because the style of a visited link
  cannot be read by a script.

### Text contrast

Sizes are `px / weight`.

| Text                                                                     | Colours               | Size                              | Ratio | AA needs | Result |
| ------------------------------------------------------------------------ | --------------------- | --------------------------------- | ----- | -------- | ------ |
| Body text, `h2`, suspension `h3`, table cells, `code`, legends           | `#ededed` / `#090909` | 14 / 400, 14 / 500, 13 / 400–700  | 17.01 | 4.5      | Pass   |
| Incident card title (`h3` without its own rule)                          | `#ededed` / `#090909` | 16.38 / 700                       | 17.01 | 4.5      | Pass   |
| Page title `h1`                                                          | `#ededed` / `#090909` | 26 / 550                          | 17.01 | 3        | Pass   |
| Form labels; incident form field text                                    | `#ccc` / `#090909`    | 13 / 400                          | 12.40 | 4.5      | Pass   |
| Secondary button on the page                                             | `#ccc` / `#090909`    | 12 / 500                          | 12.40 | 4.5      | Pass   |
| Metric period summary                                                    | `#aaa` / `#090909`    | 14 / 400                          | 8.57  | 4.5      | Pass   |
| User table header, email and UUID; directory note; user pagination       | `#999` / `#090909`    | 13 / 500, 13 / 400, 11 / 400, 12  | 6.99  | 4.5      | Pass   |
| `.description`; server table header, caption, UUID; server pagination    | `#929292` / `#090909` | 14 / 400, 12 / 500, 12 / 400, 11  | 6.40  | 4.5      | Pass   |
| Help text under the suspension tool                                      | `#888` / `#090909`    | 13 / 400                          | 5.62  | 4.5      | Pass   |
| Link on the page, unvisited (browser default)                            | `#9e9eff` / `#090909` | 14 / 400, 12 / 400                | 8.33  | 4.5      | Pass   |
| Link on the page, visited (browser `VisitedText`)                        | `#d0adf0` / `#090909` | 14 / 400, 12 / 400                | 10.35 | 4.5      | Pass   |
| Header brand name; navigation link                                       | `#ededed` / `#0b0b0b` | 14 / 600, 13 / 400                | 16.81 | 4.5      | Pass   |
| Active navigation link                                                   | `#ededed` / `#191919` | 13 / 400                          | 15.02 | 4.5      | Pass   |
| Secondary button in the header                                           | `#ccc` / `#0b0b0b`    | 12 / 500                          | 12.26 | 4.5      | Pass   |
| Header "Staff" label                                                     | `#999` / `#0b0b0b`    | 12 / 400                          | 6.91  | 4.5      | Pass   |
| Header project name                                                      | `#888` / `#0b0b0b`    | 13 / 400                          | 5.55  | 4.5      | Pass   |
| Navigation label "Workspace"                                             | `#777` / `#0b0b0b`    | 12 / 400                          | 4.40  | 4.5      | Fail   |
| Header divider (decorative, `aria-hidden`)                               | `#444` / `#0b0b0b`    | 20 / 300                          | 2.02  | Exempt   | —      |
| Input and select text; card title and body; report status; activity chip | `#ededed` / `#111`    | 14 / 400–600, 12 / 400            | 16.13 | 4.5      | Pass   |
| Metric value                                                             | `#ededed` / `#111`    | 36 / 400                          | 16.13 | 3        | Pass   |
| Report reason                                                            | `#ddd` / `#111`       | 14 / 400                          | 13.90 | 4.5      | Pass   |
| Dossier subsection title; secondary button in a card                     | `#ccc` / `#111`       | 14 / 700, 12 / 500                | 11.76 | 4.5      | Pass   |
| Pending report status                                                    | `#e7c27a` / `#111`    | 14 / 600                          | 11.15 | 4.5      | Pass   |
| Metric coverage and observation time; dossier tag                        | `#aaa` / `#111`       | 12 / 400, 11 / 400                | 8.13  | 4.5      | Pass   |
| Dossier fact names, notes and table header                               | `#929292` / `#111`    | 14 / 400, 12 / 400, 12 / 500      | 6.07  | 4.5      | Pass   |
| Link in a card, unvisited (browser default)                              | `#9e9eff` / `#111`    | 14 / 400, 12 / 400 monospace      | 7.90  | 4.5      | Pass   |
| Link in a card, visited (browser `VisitedText`)                          | `#d0adf0` / `#111`    | 14 / 400, 12 / 400 monospace      | 9.82  | 4.5      | Pass   |
| Input placeholder "Starts with…" (browser default)                       | `#757575` / `#111`    | 14 / 400                          | 4.10  | 4.5      | Fail   |
| Default button                                                           | `#111` / `#ededed`    | 14 / 500 (13 in an error message) | 16.13 | 4.5      | Pass   |
| Default button, hover                                                    | `#111` / `#d6d6d6`    | 14 / 500                          | 12.99 | 4.5      | Pass   |
| Secondary button, hover                                                  | `#ccc` / `#1b1b1b`    | 12 / 500                          | 10.73 | 4.5      | Pass   |
| Error message                                                            | `#e7aeae` / `#1a1111` | 13 / 400                          | 9.77  | 4.5      | Pass   |

### Boundaries, states and focus

| Element                                                       | Colours                                          | Ratio          | AA needs | Result |
| ------------------------------------------------------------- | ------------------------------------------------ | -------------- | -------- | ------ |
| Focus outline on the page, header, card and error backgrounds | `#ddd` / `#090909`, `#0b0b0b`, `#111`, `#1a1111` | 13.66 to 14.66 | 3        | Pass   |
| Text input and user-search select at rest, against the page   | border `#333`, fill `#111` / `#090909`           | 1.58 and 1.05  | 3        | Fail   |
| Text input border on hover                                    | `#555` / `#090909`                               | 2.67           | 3        | Fail   |
| Text input border while focused                               | `#999` / `#090909`                               | 6.99           | 3        | Pass   |
| Incident form fields: border against page                     | `#777` / `#090909`                               | 4.45           | 3        | Pass   |
| Default button fill against page                              | `#ededed` / `#090909`                            | 17.01          | 3        | Pass   |
| Active navigation item: fill against the other items          | `#191919` / `#0b0b0b`                            | 1.12           | 3        | Fail   |

The active navigation item differs from the others only by that fill. React Router also
marks it with `aria-current="page"`, which assistive technology reads.

The `.secondary-button` outline (`#333`) reaches 1.58 on the page, 1.56 in the header and
1.49 in a card. WCAG 1.4.11 does not require a boundary when a text label identifies the
control, and the labels pass above; the figure is recorded because the outline is the only
cue that separates these buttons from plain text.

### Disabled controls

WCAG exempts inactive controls from contrast requirements. These values are recorded for
reference only.

| Control                                 | Composited colours    | Ratio |
| --------------------------------------- | --------------------- | ----- |
| Default button, disabled, on the page   | `#0d0d0d` / `#7b7b7b` | 4.59  |
| Text input, disabled, on the page       | `#7b7b7b` / `#0d0d0d` | 4.59  |
| Secondary button, disabled, on the page | `#6b6b6b` / `#090909` | 3.71  |
| Secondary button, disabled, in a header | `#6c6c6c` / `#0b0b0b` | 3.72  |
| Secondary button, disabled, in a card   | `#6f6f6f` / `#111`    | 3.73  |

### Text sizes

Every size is declared in `px` except `h3` elements without their own rule, which take the
browser's `1.17em` of the 14 px root. WCAG 2.x sets no minimum text size.

| Size     | Where                                                                                                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 36 px    | Metric value                                                                                                                                                                                         |
| 26 px    | Page title `h1`                                                                                                                                                                                      |
| 20 px    | Header divider (decorative)                                                                                                                                                                          |
| 16.38 px | Incident card titles                                                                                                                                                                                 |
| 14 px    | Body text, `h2`, dossier and suspension `h3`, inputs, selects, default buttons, server and dossier table cells                                                                                       |
| 13 px    | Form labels, navigation links, header project name, error messages and controls inside them, suspension help text, the user table, incident form fields                                              |
| 12 px    | Secondary buttons, header "Staff" label, navigation label, "Investigate" links, server and dossier table headers, table caption, pagination labels, notes, evidence IDs, activity days, metric notes |
| 11 px    | Server UUID under its name, user UUID in the user table, dossier tags                                                                                                                                |

## Known gaps

No style was changed for this document. These are open follow-ups.

1. The navigation label "Workspace" has 4.40:1 contrast; AA needs 4.5:1.
2. The input placeholder has 4.10:1 in Chrome 158, because no `::placeholder` rule sets
   its colour.
3. Text inputs and the user-search select are separated from the page by 1.58:1 (border)
   and 1.05:1 (fill) until they are focused; AA needs 3:1.
4. The current navigation item is shown only by a 1.12:1 fill change.
5. Link colours outside the navigation, the placeholder colour, checkboxes, native pickers
   and some focus rings depend on the browser. Only Chrome was measured.
6. The smallest text is 11 px (UUIDs and tags) and sizes are fixed in `px`. Whether that
   is adequate on a phone has not been assessed.
7. The interface is English while the Web and Android clients are Spanish, and the page
   declares `lang="en"` with a Spanish meta description.
8. There is no light theme, and `primary-button`, `live-reconnecting` and `dossier-error`
   have no styles.
9. Not verified here: other browsers, a phone-sized device, a screen reader, or the
   running application against a backend.
