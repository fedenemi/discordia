# Unified frontend UI validation

## Scope

On 2026-09-24, `integrate/DIS-139` combined the existing frontend branches below
without promoting to `dev` or `main`:

| Source                     | Integrated revision | Existing capability retained                                            |
| -------------------------- | ------------------- | ----------------------------------------------------------------------- |
| `origin/dev`               | `09cf6de`           | Own-profile read/edit, invitations, paginated servers, channel deletion |
| `origin/integrate/DIS-117` | `eb738a5`           | Web/Mobile password recovery and reset                                  |
| `origin/integrate/DIS-138` | `e9f6025`           | Web channel history                                                     |
| `origin/integrate/DIS-142` | `7b096eb`           | Web/Mobile unread indicators                                            |

The branch already contained Mobile channel history and both message composers.
The visual changes retain current adapters, validation, permission checks,
session isolation, and routes. Shared contract changes come from these existing
feature branches, not a new backend design.

## Presentation changes

- Web uses a viewport-sized shell, fixed navigation, independently scrolling
  content, compact authentication, and responsive server/profile screens.
- Chat keeps its header and composer outside message scrolling. The input grows
  upward to four lines; loading older history preserves the reading position.
- Mobile uses compact server rows, a floating create action, fixed navigation,
  and a keyboard-avoiding chat composer. Profile controls remain outside the
  scrolling content; its editor and channel-deletion dialog avoid the keyboard.
- Existing management actions and unread indicators remain available alongside
  channel navigation. Web also shows accessible unread markers in the context
  panel. Fixture messaging does not change authoritative Notifications state.

## Completed local checks

`npm run validate` passed with Node 22.22.3:

- formatting, lint, and TypeScript checks;
- 223 shared tests, 62 Web tests, and 34 Mobile tests (319 total);
- production Web build and Android/iOS Expo exports.

Mobile lint reports an existing `react-hooks/exhaustive-deps` warning in the
imported `src/app/reset-password.tsx` route. The validation command exits zero;
this presentation work does not alter recovery lifecycle logic.

A temporary Chromium preview injected fixture adapters into the current App.
It was removed from the repository after checking:

- seven base screens at 1440×900, 1024×768, 800×600, 390×844, and 320×640;
- 27 additional form states at widths 320, 800, and 1024, covering profile
  editing/saving, invitations/created links, channel creation/deletion, recovery,
  and reset;
- no horizontal overflow or browser runtime errors in those checks;
- fixed navigation with 45 servers, composer anchoring, multiline bounds,
  history scroll preservation, incoming messages while reading and at the bottom,
  send deduplication, failed-draft preservation, context switching, and retry UI.

## Remaining acceptance boundaries

These checks use fixture data and do not prove live Gateway or realtime behavior.
The default chat/history adapter remains a fixture pending the approved client
handshake. Native exports and component tests do not prove physical Android
keyboard, safe-area, rotation, or deep-link behavior. Those checks still require
a device. No deployment or promotion to a shared base branch is included.
