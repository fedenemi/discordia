# Team Workflow

This document defines the working agreement for Discordia client work. The
Infrastructure documentation remains the source of truth when it provides a
more specific process or a later decision.

## Issue and branch ownership

- Work is tracked in Linear. Move an issue to **In Progress** when development
  begins; move it to **In Review** when it is deployed to `dev` and under test;
  close it only after the production behavior is confirmed.
- Create one branch per Linear issue. Branch names use the issue identifier and
  its Linear label:
  - `feature/DIS-XXX` for a new feature;
  - `fix/DIS-XXX` for a defect correction;
  - `chore/DIS-XXX` for documentation, configuration, or maintenance; and
  - `hotfix/DIS-XXX` for an urgent production correction.
- Branches start from `main`. The only exception is an explicit dependency on
  another unmerged issue branch; in that case, branch from that dependency and
  record the relationship in Linear and the pull request.
- Split oversized work into Linear sub-issues with concrete deliverables. Each
  sub-issue receives its own branch and reviewable pull request.

## Integration and review

- Open a clear pull request to `dev` only after required checks are green. The
  description references both the Linear issue and the relevant user story from
  the coursework statement.
- Validate the integrated behavior in `dev`. A pull request to `main` requires
  the same green checks and successful integration validation.
- When a branch conflicts with `dev`, create `integrate/DIS-XXX` from `dev` and
  merge the issue branch into that integration branch to resolve and validate
  conflicts. Never merge `dev` directly into an individual feature, fix, chore,
  or hotfix branch.
- Keep commits atomic and pull requests focused, reviewable, and free of
  unrelated formatting or refactoring.

## Coordination and decision making

- Use a separate agent chat or development context for each Linear issue. Keep
  the issue context complete enough to make safe decisions rather than reducing
  analysis on complex work.
- Ask before deciding ambiguous technology, workflow, product, or business
  questions. Early clarification is preferred to an unreviewed assumption.
- Keep Linear current and use the designated Discord channels to announce work,
  blockers, and handoffs. Review the current Linear cycle for the agreed minimum
  scope and available work; report blockers promptly so they can be removed.
- Completing assigned work early is an opportunity to continue with prioritized,
  unblocked cycle work after confirming ownership and scope.
