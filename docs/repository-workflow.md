# Repository workflow

This document defines the shared Git and CI rules for Discordia repositories.
The policy lives here; each repository owns the workflow that runs its own
checks.

## Branches

| Work | Name | Cut from | Merge into |
| --- | --- | --- | --- |
| Product change | `feature/<ISSUE-ID>` | `main` or its required work branch | `dev` |
| Bug fix | `fix/<ISSUE-ID>` | `main` or its required work branch | `dev` |
| Maintenance, documentation, or configuration | `chore/<ISSUE-ID>` | `main` or its required work branch | `dev` |
| Urgent correction | `hotfix/<ISSUE-ID>` | `main` | `dev` |
| Conflict resolution for a work branch | `integrate/<ISSUE-ID>` | Current `dev` | `dev` |
| Promotion to production | `release/<RELEASE-ID>` | Current `dev` | `main` |

`<ISSUE-ID>` is the exact Linear identifier, such as `DIS-98`. Do not append a
slug. Create the Linear issue before starting the branch. `<RELEASE-ID>` is the
agreed release version or date, not a work issue identifier.

Before creating a work branch, inspect the issue's direct blockers and linked
shared-contract issues. Check whether their required code is already in this
repository's `main`; being merged into `dev` is not enough. Start independent
work from up-to-date `main`. If implementation requires an unmerged change in
the same repository, branch from that dependency's work branch and record the
base branch and prerequisite issue in the pull request. Integrate the
prerequisite before the dependent work; do not merge unfinished prerequisite
code just to unblock a dependent pull request. Preserve prerequisite commit
ancestry during integration so dependent branches do not reintroduce the same
changes. For a contract owned by another repository, agree on its versioned
examples and branch independently in each repository; Git branches cannot
carry commits across repositories.

When creating a work branch from a remote ref, prevent Git from assigning that
ref as its upstream:

```bash
git fetch origin
git switch --no-track -c feature/DIS-98 origin/main
git push --set-upstream origin HEAD
```

Before committing or pushing, `git branch -vv` must show that a published work
branch tracks `origin/<same-branch>`, never `origin/dev` or `origin/main`. Repair
a mismatch with `git branch --unset-upstream` followed by
`git push --set-upstream origin HEAD`. Never push a work-branch refspec to `dev`
or `main`.

`dev` must always be releasable. Do not merge unfinished work into it. A release
branch is cut from verified, current `dev` and normally groups multiple completed
issues. A single-issue release requires a stated reason, such as an urgent fix.
After merging a hotfix into `dev`, include it in a release pull request; hotfixes
never bypass CI or merge directly into `main`.

Direct pushes and force pushes to `dev` and `main` are not allowed. Discordia
promotes to `main` only from `release/*`. Never merge or rebase `dev` into a
feature, fix, chore, hotfix, or dependent work branch.

## Integration and promotion

1. Finish the scoped work and its local validation. Open a pull request to
   `dev`; wait for every required check on the latest revision to pass.
2. If it conflicts with `dev`, create `integrate/<ISSUE-ID>` from current `dev`,
   merge the work branch into it, and resolve conflicts there. Open its pull
   request to `dev`, linking the original work pull request. Keep feature
   implementation fixes on the work branch and merge those updates into the
   integration branch. Never merge the integration branch back into the feature.
3. Validate the combined result and wait for all required integration pull
   request checks before merging to `dev`. Supersede the original pull request
   if its work was delivered through the integration pull request; do not merge
   it again. Any new commit or conflict resolution invalidates earlier results.
4. Wait for checks on the resulting `dev` commit and verify the affected runtime
   flows. Cut `release/<RELEASE-ID>` from that exact `dev` revision, list the
   included issues, and open a pull request from the release branch to `main`.
   Never open or merge a `main` pull request from `dev`, a work branch, or any
   other non-release branch.
5. Before merging the release, inspect migration heads in each affected
   repository using its migration tooling. If migrations from included issues
   created divergent heads in the same lineage, reconcile them on the release
   branch without rewriting applied migrations. Verify the migration path from
   the current `main` schema and rerun required checks on the reconciled release
   revision. Record the head check and any reconciliation in the release pull
   request. Carry release-only reconciliation commits back into `dev` through a
   pull request before the next release.
6. Merge the release to `main` only after all required checks pass on the final
   release revision. Any change to the release revision requires fresh evidence.

Example: `feature/DIS-98` starts at `main`; dependent `feature/DIS-102` starts at
`feature/DIS-98`. Deliver DIS-98 first. If DIS-102 conflicts with current `dev`,
create `integrate/DIS-102` from `dev` and merge `feature/DIS-102` into it. Resolve
and verify there, merge its green pull request into `dev`, then promote the
verified green `dev` in a release branch, reconcile any divergent migration
heads, and merge its green pull request to `main`.

## Pull requests

- Every change to `dev` or `main` requires a pull request.
- A pull request into `dev` must come from an allowed work or integration branch.
- A pull request into `main` must come from `release/*`. The agent must refuse
  to open, approve, or merge a promotion from any other source branch.
- Every pull request must reference at least one Linear issue identifier in its
  title or description, for example `ABC-123`. Release pull requests must list
  all included issues and explain a single-issue release when applicable.
- When the implemented Linear issue is a sub-issue, the pull request's Linear
  section must identify both the implemented issue and its immediate parent story.
  Label their roles explicitly; referencing the parent supplies product context
  and does not claim that the parent story's remaining sub-issues are complete.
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

- CI must run for pull requests targeting `dev` or `main` and for resulting
  pushes to `dev`, so the actual integrated commit is checked before promotion.
  Separate work-branch push runs are not required.
- Each repository owns its stack-specific checks and the shared source-size
  checks. CI credentials are disposable test values.
- Repository workflows and GitHub rulesets must enforce required checks, allowed
  branch flows (including `integrate/` and the `release/*`-only source for
  `main`), and protection from direct or force pushes. This document specifies
  the policy; it is not proof that CI triggers or rulesets already implement it.
  Missing enforcement must be resolved before relying on this promotion flow.
