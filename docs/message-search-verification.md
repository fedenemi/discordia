# Message search verification — DIS-318

> **Superseded UI (DIS-395).** This document describes the Web and Android
> interface that DIS-395 replaced. The components, files, control placement and
> validation records it names no longer exist. Shared behavior and backend
> contracts it cites still apply. For the current clients see the
> [Web](../apps/web/docs/architecture.md) and
> [Android](../apps/mobile/docs/architecture.md) documents.

Local verification on 2026-10-20, on `feature/DIS-318` based on
App `c677b907e7705fb62ea9080ebf1249cf491b074c`. Production source fingerprint:
`3a58017c57d1fb0d0be510bd2739500659a40991b94b69b5c3d2a1d536a420a2`.
This SHA-256 covers the sorted task-owned production TS/TSX/CSS paths and their
contents, separated by null bytes; tests and documentation are excluded.
It identifies the implementation before the subsequent Mobile button styling
adjustment recorded below.

Host checks used Node 22.22.3/npm 10.9.8, supported by the README. The isolated
Android Docker builder installed npm 11.19.0 with Node 22.22.3.

## Automated checks

The public build origins below are disposable local inputs, never credentials.
Commands run from App unless marked otherwise.

| Command                                                                                     | Result                           | Evidence                                                                                                                |
| ------------------------------------------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `npm run format:check`                                                                      | Exit 0                           | Repository formatting passes; only task-owned files were formatted                                                      |
| `npm run lint`                                                                              | Exit 0 with one existing warning | No new lint errors; existing `RegistrationEnergy.tsx:133` cleanup-ref warning remains                                   |
| `npm run typecheck`                                                                         | Exit 0                           | Mobile, Web and Shared types, including isolated transport acceptance, pass                                             |
| `VITE_API_BASE_URL=http://127.0.0.1:18006 npm run build:web`                                | Exit 0                           | Web TypeScript and production build pass; existing bundle-size/tool timing warnings remain                              |
| `npm run test:coverage --workspace=@discordia/shared`                                       | Exit 0                           | 1,800 tests; 87.21% statements and 82.75% branches                                                                      |
| `VITE_API_BASE_URL=http://127.0.0.1:32771 npm run test:coverage --workspace=discordia-web`  | Exit 0                           | 383 tests; 77.27% statements and 72.58% branches                                                                        |
| `EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npm run test --workspace=discordia-mobile` | Exit 0                           | All 332 tests pass with normal timeouts, without concurrent Gradle compilation                                          |
| `bash scripts/assert-message-search-gateway.sh`                                             | Exit 0 for the contract test     | One real Gateway/Users/Servers/two-Communications acceptance test; the keeper mode was then used for browser acceptance |
| `EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npm run build:mobile`                      | Exit 0                           | Final-source Android and iOS exports pass; exports do not prove device behavior                                         |
| `bash -n scripts/assert-message-search-gateway.sh`                                          | Exit 0                           | Runner shell syntax passes                                                                                              |
| In-memory compilation of `scripts/message-search-fixtures.py`                               | Exit 0                           | Fixture Python syntax passes without writing generated sources                                                          |
| `git diff --check` and TypeScript AST inspection                                            | Exit 0                           | No whitespace errors; new production functions are at most 50 lines and source files remain below 1,000 lines           |

Two earlier native-suite attempts timed out in unrelated import/moderation tests
while Gradle was active. The failed import test passed independently, and the final
default native suite passed all 332 tests in 4.34 seconds in the final validation,
without concurrent Gradle compilation.
No test expectations, repository timeout settings or unrelated source were changed.

Validation includes a correction for the pre-existing Mobile type error in
`src/components/ui/MotionPressable.tsx`: its style callback now receives the
already-tracked `hovered` value alongside `pressed`, matching Expo's
`types/react-native-web.d.ts` augmentation of `PressableStateCallbackType`.
The original callback matched the base commit; the installed React Native version
matches the lockfile (`0.86.3`). There is no evidence of a React upgrade, and this
correction changes no dependency or business rule. All workspace typechecks pass.

The final complete validation passed with exit 0:

```sh
VITE_API_BASE_URL=http://127.0.0.1:18006 \
EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:18006 npm run validate
```

This includes formatting, lint, all workspace typechecks, all 2,515 tests and
Web/Android/iOS production exports with the corrected callback. Shared coverage
remains 87.21% statements/82.75% branches; Web coverage is 77.27%/72.60% in this run.
The existing lint warning, Web chunk-size warning and Metro color-environment
warning remain visible. The final log is `/tmp/dis318-validate-final.log`.

## Real provider and browser acceptance

The runner used its own disposable project and databases. Provider source inputs:

| Owner          | Revision                                   |
| -------------- | ------------------------------------------ |
| Communications | `ceba446855c60982ac4c841c7216ac0162aa560a` |
| Servers        | `2d771454ffb203931a569a389dde4a988be176eb` |
| Gateway        | `5053e21d4c9a297a7fbac26f81e9d49d14b469a6` |
| Users          | `b658f31844e2995ce6e29d4bb7bc4d4dfced5d56` |

The TypeScript reader consumed real filters, descending continuation, 54 matching
messages over two pages, literal/accent-sensitive text, a former author, profile
names, cross-server denial, current-member roster denial, permission revocation
and session absence. All writes and identities used public Gateway contracts;
there were no database shortcuts or mocked authorization providers.

The in-app browser exercised the real Web app at 1280×720 and 320×720:

- Text search returned 50 results, then 54 after **Cargar más**.
- Selecting **Filtrar por autor Former Author** reduced results to the departed
  author's message, despite the requester's lack of roster-management permission.
- No matches showed the explicit empty state. The 320 px dialog had no horizontal
  overflow, and controls remained reachable.
- Removing `view_channels` through the owner's public role API invalidated the
  visible channel scope and cleared previously displayed results. A new search
  showed access denied rather than no matches. Original grants were restored.
- Stopping both disposable Communications instances produced safe failure
  feedback. After restart and readiness, explicit retry recovered results.
- Escape closed the dialog and restored focus to its entry. Opening/closing search
  from the conversation header preserved an unsent composer draft.

Browser acceptance did not test spoken assistive-technology output. The disposable
stack intentionally omitted Notifications, so existing unread-unavailable feedback
was unrelated to search acceptance. No production or shared development data was used.

## Android artifact and remaining acceptance

The local testing APK compiled successfully before the
`MotionPressable` correction, using the existing Docker builder:

```sh
docker buildx build --progress=plain --file apps/mobile/Dockerfile.local \
  --build-arg EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:32771 \
  --build-arg APP_SOURCE_DIRTY=true \
  --output type=local,dest=/tmp/dis318-android .
```

Exit 0; Gradle reported `BUILD SUCCESSFUL`. Dependency deprecation, native compiler and cross-filesystem hard-link fallback warnings were retained. The maintained builder verified the APK
signature, bundled JavaScript, arm64 libraries, local HTTP manifest and embedded
Gateway origin. APK size: 142,241,548 bytes. APK SHA-256:
`e9486e14a81ab3eef3d7d8fbe11471e74681f468255d01da3bb96b86459a9f81`.

Build metadata records `source_dirty: true`, `source_revision: unknown` and
`signing: local-testing-only`. Its production source fingerprint was
`885addf3a7b3a30b51a04668cc14f199492105b85bb6f2f88460b47876c351d0`;
the final-source fingerprint at the top includes the later callback correction.
The APK was not rebuilt for that correction. The origin belongs to the disposable test
stack and is not a deployment endpoint. Rebuild for the intended device's
reachable Gateway; do not distribute this testing-signed HTTP APK as production.

No Android device or ADB was available. Installation, physical Android delivery,
TalkBack speech, large native system text and native background/foreground behavior
against the real provider remain unverified. Component tests exercise cancellation,
background, Back and filter behavior but do not replace those device checks.

New runtime environment variables: **None**. New migrations in App: **None**.
No dependencies or Gateway routes were added. Communications' existing DIS-317
migration remains a provider deployment prerequisite, not a migration introduced
by DIS-318.

## Subsequent Mobile button styling

Following physical-phone feedback, Mobile search actions use filled, rounded
buttons with centered bold labels and press feedback. The primary search action
uses the violet action color, while text fields retain a dark input surface.
Search behavior and Web presentation are unchanged.

Focused verification passed: all seven `MessageSearch.test.tsx` tests, Mobile
`npm run typecheck`, ESLint for `MessageSearch.tsx`, Prettier and `git diff --check`
(exit 0 each). The user subsequently confirmed that search works on a physical
phone through Expo Go and that the adjusted actions are clearly recognizable as
buttons. This does not establish TalkBack, large-text, standalone APK or native
voice acceptance.

The same complete `npm run validate` command above passed again with exit 0 on
the adjusted presentation: Shared 1,800 tests,
Web 383 tests, Mobile 332 tests, all typechecks and Web/Android/iOS exports.
Known warnings remain unchanged. The log is `/tmp/dis318-precommit-validate.log`.
Its production source fingerprint, using the same method as above, is
`4faa2419621b8ba9eb04b9d3f41a608cc00a9c26dbf5f96a7d57b5f9333a775f`.
The standalone APK was not rebuilt for the styling adjustment.
