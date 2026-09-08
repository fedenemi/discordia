# Work templates

Use these templates only to create or materially rewrite a Linear issue or a
pull-request description. They do not define implementation scope and must not
be used to guess missing information in an existing issue.

## Issue contract

Before implementation, refine each active issue to include:

- an observable outcome;
- exact `Repo:<repository>` labels, owners, and expected paths;
- constraints and explicit out-of-scope behavior;
- acceptance criteria with exact evidence that will prove them;
- relevant migration, configuration, contract, authorization, data,
  idempotency, concurrency, and deployment risks.

Add a focused Mermaid diagram when the issue crosses repositories, runtime
components, ownership, or an asynchronous boundary and one contract is not
enough to make the interaction obvious. Do not copy a canonical architecture
diagram into the issue.

## Planning subissue

Use this short scaffold for upcoming work, then refine it when implementation
starts according to [Progressive issue refinement](agent-workflow.md#progressive-issue-refinement).
Link the parent rather than duplicating its acceptance criteria. Implementation
and verification belong together; refine only material risks and unresolved contracts.

```markdown
**Outcome:** One observable part of the parent's approved scope.
**Repository:** `discordia-...`
**Starting points:** Existing paths to inspect; confirm exact edits at the start.
**Dependencies:** Direct prerequisite issues or contracts; distinguish contract agreement from integration readiness.
**Refine at start:** Remaining decisions, relevant parent criteria, and exact verification.

Follow `discordia-infra/docs/agent-workflow.md#progressive-issue-refinement`.
```

## Feature

```markdown
## Problem

The user or system problem, without prescribing unnecessary implementation.

## Observable outcome

What becomes possible and who can observe it.

## Scope

- Repositories and owners:
- Expected paths:
- Contracts or dependencies:

## Constraints

-

## Out of scope

-

## Acceptance criteria

- [ ] AC1 — observable result; evidence: exact test or runtime check.

## Verification

- Static checks:
- Tests:
- Runtime cases:

## Risks

- Migration/configuration:
- Contract/authorization/data:
- Idempotency/concurrency:
- Deployment/rollback:
```

## Bug or hotfix

```markdown
## Summary

One observable statement of the defect and its impact.

## Expected behavior

What should happen.

## Actual behavior

What happens instead, including the useful error or status.

## Reproduction and evidence

1. Starting state and environment.
2. Minimal action or request.
3. Observable failure.

Do not include secrets in logs, screenshots, or request data.

## Scope

- Repositories and owners:
- Expected paths:
- Direct consumers:

## Constraints and out of scope

-

## Acceptance criteria

- [ ] AC1 — the original reproduction passes; evidence: exact regression check.
- [ ] Relevant failure or nearby regression behavior is verified.

## Risks

- Migration/configuration:
- Contract/authorization/data:
- Idempotency/concurrency:
- Deployment/rollback:
```

## Chore or technical debt

```markdown
## Current cost or risk

The concrete maintenance cost, fragility, or delivery risk.

## Observable outcome

What becomes simpler, safer, or verifiably faster.

## Invariant to preserve

Existing behavior and contracts that must remain unchanged.

## Scope

- Repositories and owners:
- Expected paths:

## Out of scope

-

## Acceptance criteria

- [ ] The named cost or risk is measurably reduced; evidence: exact check.
- [ ] Preserved behavior passes the identified checks.

## Risks

- Migration/configuration:
- Contract/authorization/data:
- Idempotency/concurrency:
- Deployment/rollback:
```

## Communication diagram

````markdown
## Architecture / communication path

```mermaid
flowchart LR
  actor["Actor or entry point"] -->|request or event| owner["Owning component"]
  owner -->|contract| dependency["Direct dependency"]
  owner -->|read or write| state["Persistence or configuration owner"]
```
````

Remove irrelevant nodes. Label asynchronous edges and include direct consumers
needed to understand compatibility. The diagram is a hypothesis to verify
against current source, not architecture authority.

## Pull request

```markdown
## Linear

- ABC-123

## Summary

- What changed and why.
- Observable outcome delivered.

## Scope and boundaries

- Repositories/components changed:
- Contracts or consumers affected:
- Explicitly out of scope:

## Acceptance criteria

- [ ] AC1 — status and supporting evidence.

## Verification

| Command or runtime case | Result | Proves |
| --- | --- | --- |
| `exact command` | Passed | Acceptance criterion or invariant |

## Impact

- Migration-sensitive: No — reason.
- Configuration-sensitive: No — reason.
- Contract/deployment impact: None — reason.
- Remaining risk or skipped verification: None.
```

Use `Not run — <reason>` instead of claiming success for skipped verification.
Remove empty optional lines, but keep every material impact visible.
