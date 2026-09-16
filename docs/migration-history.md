# Local migration history

## Sources

- Web: `discordia-web`, `demo/DIS-21-web-mock`, `df0bd81d1888b831ec5f90146100761a25933817`.
- Mobile: `discordia-mobile`, `demo/DIS-21-mobile-mock`, `59372b1accf8739df97c31b240337629a45ebf4f`.

The source repositories were read without modification. Commits in this repository
are new migration commits: paths, dependencies and shared implementations differ
from the originals, so their hashes and authorship are not copied. The breakdown
retains the original units of work: tooling, authentication contracts, validation,
mock services, Gateway preparation, session state, UI controls and feature screens.

## Existing issue branches

| Branch            | Base and prerequisites                                                    | Scope                                                                                                      | Parent story |
| ----------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------ |
| `feature/DIS-100` | Initial history in the previously empty repository                        | Workspace foundation, common authentication services, shared login/session hooks and Web login/Home/logout | DIS-21       |
| `feature/DIS-101` | `feature/DIS-100`                                                         | Mobile tooling, login/Home/logout and platform context                                                     | DIS-21       |
| `feature/DIS-103` | `feature/DIS-100`                                                         | Shared registration hook and Web registration                                                              | DIS-17       |
| `feature/DIS-104` | `feature/DIS-101`, then merge `feature/DIS-103` for shared registration   | Mobile registration                                                                                        | DIS-17       |
| `feature/DIS-116` | `feature/DIS-103`                                                         | Shared recovery/reset hooks and Web recovery/reset                                                         | DIS-20       |
| `feature/DIS-117` | `feature/DIS-104`, then merge `feature/DIS-116` for shared recovery/reset | Mobile recovery/reset and migration record                                                                 | DIS-20       |

The dependency merges preserve the shared commits' ancestry instead of copying
their logic. `feature/DIS-117` contains the complete combined application. Each
feature branch remains available for inspection. No new Linear issue was created
and no existing issue was changed. These IDs retain their original feature scope;
the repository migration does not claim backend completion.

The repository had no initial commit or local `main`/`dev` ref. Its first commit
was created on `feature/DIS-100`. No protected branch was created or updated.
No branch was pushed and no pull request or deployment was created.

## Context and validation

Each platform keeps its README, CONTRIBUTING guide, AGENTS instructions,
architecture, design, implementation conventions, product coverage, backend
integration notes, workflow pointer and original PDF mockup under `apps/web` or
`apps/mobile`. Shared business logic belongs in `packages/shared`.

Existing test files are committed alongside the behavior they cover. Tests,
builds and emulators were not run while organizing this history, as requested.
Git checks only confirm the commit tree, file preservation and clean working tree.
Android visual validation remains pending; native exports do not establish it.

Follow the canonical Infra repository workflow before future integration or
publication. The local branches and commits do not establish CI approval.
