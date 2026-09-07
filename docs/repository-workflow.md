# Repository workflow

This document defines the shared Git and CI rules for Discordia repositories.
The policy lives here; each repository owns the workflow that runs its own
checks.

## Branches

| Work | Name | Cut from | Merge into |
| --- | --- | --- | --- |
| Product change | `feature/<ISSUE-ID>` | `dev` | `dev` |
| Bug fix | `fix/<ISSUE-ID>` | `dev` | `dev` |
| Maintenance, documentation, or configuration | `chore/<ISSUE-ID>` | `dev` | `dev` |
| Urgent correction | `hotfix/<ISSUE-ID>` | `main` | `dev` |

`<ISSUE-ID>` is the exact Linear identifier, such as `ABC-123`. Do not append a
slug. Create the Linear issue before starting the branch.

`dev` is the only branch promoted to `main` and must always be releasable. Do not
merge unfinished work into it. After merging a hotfix into `dev`, immediately
promote `dev` through a normal pull request; hotfixes never bypass CI.

Direct pushes and force pushes to `dev` and `main` are not allowed. Discordia
does not use `release/` or `integrate/` branches.

## Pull requests

- Every change to `dev` or `main` requires a pull request.
- A pull request into `dev` must come from an allowed work branch.
- A pull request into `main` must come from `dev`.
- Every pull request must reference at least one Linear issue identifier in its
  title or description, for example `ABC-123`. Promotion pull requests may
  reference multiple issues.
- Approval is optional. The author may merge once every required check passes.
- Failed, canceled, skipped, or pending required checks block the merge.

Keep pull requests focused. Use [Work templates](templates.md) when drafting an
issue or pull-request description.

## Local verification

Before finishing a task or pushing a branch:

1. Format only the files changed for that task. Never run a repository-wide
   formatter unless the task is an intentional formatting migration.
2. During implementation, run focused checks only when they guide the next
   change. Do not rerun the complete suite after each small edit.
3. Once the implementation is coherent, run the repository's documented full
   validation command. After fixing a failure, rerun its focused check and then
   perform one final complete validation.
4. Include integration tests when the change touches persistence, networking,
   migrations, or an external-service adapter.

Each repository documents one full validation command that matches its CI.
Passing locally does not replace required CI.

## CI and enforcement

- CI runs only for pull requests targeting `dev` or `main`, not for work-branch
  pushes or the resulting merge push.
- Each repository owns its stack-specific checks and the shared source-size
  checks. CI credentials are disposable test values.
- GitHub rulesets enforce required checks, allowed branch flows, and protection
  from direct or force pushes. This policy is not proof that they are enabled.
