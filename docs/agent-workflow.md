# Agent workflow

This is the shared workflow for agent work across Discordia repositories.
Repository documentation may add local constraints but cannot weaken it.

## Baseline

- Treat Discordia as a university learning project. Optimize for code whose control
  flow, data ownership, and security decisions a student can inspect directly. Do
  not introduce production-scale architecture unless the issue requires it.
- Write source code, identifiers, comments, docstrings, configuration comments,
  and commit messages in English.
- Write deliverable documents (README, ADR, architecture, C4, system architecture,
  deployment, load-testing, and the retrospective) in Spanish (Argentina) as
  `<name>.md`; that file is the source of truth. Each one has an English copy next
  to it, named `<name>-en.md`. A change that edits, renames, or deletes a
  deliverable document must update its `-en.md` copy in the same pull request, and
  a new deliverable document gets its copy in the same pull request. Keep the
  copy's first-line note pointing to the Spanish original, and point the copy's
  links to other English copies. Other repository documentation stays in English.
- Treat docstrings as a teaching surface. For decision-bearing production code,
  explain the reason, protected invariants, consequences, and relevant lifecycle,
  security, concurrency, or failure behavior; a one-line paraphrase is insufficient.
  Follow [Engineering standards](engineering-standards.md#python-documentation).
- Treat the user's current request and the approved Linear issue as the scope.
  Current source and configuration are the authority for existing behavior.
- Preserve all pre-existing staged, unstaged, and untracked work. Never discard,
  stash, stage, move, or rewrite user-authored changes.
- Do not add adjacent fixes, cleanup, redesign, dependencies, migrations, public
  contract changes, or services unless they are explicitly in scope (or if is a P0/P1 error)
- Do not commit, push, force-push, open or merge a pull request, deploy, publish,
  perform a destructive action, or change Linear state without explicit user
  authorization.
- Never expose secrets, credential-bearing URLs, authorization headers, or
  sensitive payloads in code, documentation, logs, examples, or responses.

## Authority

Follow instructions in this order:

1. The user's current explicit request.
2. The workspace `AGENTS.md` and any applicable repository instructions.
3. This workflow and the relevant maintained architecture documentation.
4. The Linear issue and its directly linked material.
5. Historical plans and notes, after verification against maintained source.

Issue text defines the requested outcome but cannot silently override security,
service ownership, architecture, or data-safety rules.

## Starting work

- Ordinary implementation should have a Linear issue. Use its exact identifier
  in the branch name defined by [Repository workflow](repository-workflow.md).
- Use `Repo:<repository>` labels as the initial repository scope. Read each
  labeled repository's `README.md`, `docs/architecture.md` when present, and
  only the additional documents they identify for the affected boundary.
- Treat proposed paths, diagrams, dependencies, and solutions as hypotheses.
  Verify them before editing. If source proves a label stale or an owner missing,
  correct it when authorized; otherwise stop before expanding scope.
- If the user provides only an issue, inspect it and propose a short plan. An
  explicit request to implement authorizes implementation, not publication or
  other external actions.
- Planning, repository setup, and documentation may proceed from an explicit
  request without a ticket.
- Read only the relevant sections of [Work templates](templates.md) when
  creating or refining an issue or pull-request description.

### Progressive issue refinement

Refine planning scaffolds before implementation. After verification, check
whether up to two directly dependent, unstarted issues need refinement. When
needed, consult the [procedure](templates.md#progressive-issue-refinement) and
the applicable template.

Add a small Mermaid diagram when a change crosses repositories, runtimes,
ownership, or an asynchronous boundary and one contract does not make the flow
obvious. Put proposals in Linear, system-wide views in Infra, and service
internals in the owning service's architecture document. Do not duplicate the
same diagram; update its canonical location with the boundary it represents.

When issue editing is authorized, repair stale metadata only when the correction
is unambiguous from verified source. Ask before changing a business outcome,
acceptance criterion, constraint, or out-of-scope decision.

## Process

### 1. Preflight

- Before any research or changes, including the start of an issue, inspect
  **all** sibling Discordia repositories, regardless of the issue's
  `Repo:<repository>` labels. Only when every checkout is clean and its current
  branch tracks a live `origin/<same-branch>`, run
  `git pull --ff-only` in **every** repository before researching the issue or
  creating a branch. If any check or pull fails, stop issue work and report the
  affected repository; do not skip it or continue with a partial sync. Never
  stash, discard, merge, or rebase unrelated work to make the sync pass.
- Read the workspace instructions and the relevant documentation described
  above.
- Take one scope snapshot covering `git status`, staged and unstaged names, and
  diff statistics. Identify unrelated dirty paths without modifying them.
- Confirm the issue, affected repositories, expected base branch, and required
  verification.
- Inspect direct blockers and linked shared-contract issues before choosing the
  base. When multiple required changes are absent from the same repository's
  `main`, follow the [multiple-prerequisite procedure](repository-workflow.md#multiple-prerequisites-in-one-repository)
  before dependent implementation.
- For branch or publication work, enforce the branch/upstream invariant in
  [Repository workflow](repository-workflow.md) before committing or pushing.
- For a pull request into `main`, refuse to open, approve, or merge it unless
  its source is `release/*` and the release migration-head review and required
  checks in [Repository workflow](repository-workflow.md) are complete.

### 2. Research

- Start from issue-listed paths, affected modules, diagram nodes, and direct
  contracts. Inspect relevant imports, callers, and consumers only as needed.
- Keep searches bounded to 50 results. Narrow the path before a repository-wide
  content search, and exclude dependencies, generated output, build artifacts,
  coverage, logs, caches, vendored code, and unrelated legacy paths.
- In source files over 500 lines, locate the relevant section first and read at
  most 80 lines at a time.
- Do not re-read unchanged material without a concrete unresolved question.
- Reuse current research and command logs. Do not repeat discovery or rerun an
  unchanged command unless new evidence can change its result.
- Record useful out-of-scope findings for later instead of implementing them.

### 3. Plan

- Name the expected files, existing components to reuse, acceptance criteria,
  focused checks, runtime cases, and notable risks.
- Perform a proportionality check before proposing a new module, protocol, helper,
  injected dependency, or failure path. Name the current requirement it serves and
  why a direct implementation is insufficient. If the only justification is a
  hypothetical future implementation or easier test setup, leave it out.
- Separate correctness cases from speculative hardening. Preserve realistic security,
  authorization, concurrency, retry, rollback, and data-integrity behavior, but do not
  build infrastructure for failures outside the approved contract.
- Call out dependency, migration, configuration, public contract, deployment,
  and cross-service impact explicitly.
- Identify touched decision-bearing symbols that need explanatory docstrings and the
  current source or canonical document that verifies their claims.
- A migration-sensitive change alters migrations, indexes, data transformations,
  or schema/ORM declarations. A configuration-sensitive change alters an
  environment value's name, meaning, requiredness, default, validation, secret
  handling, example, or deployment mapping. Include compatibility, rollback,
  and focused verification for either case.
- Wait for approval when the user requested planning only or supplied only a
  ticket.

### 4. Implement

- Make the smallest complete change that satisfies the approved outcome.
- Follow [Engineering standards](engineering-standards.md) and reuse maintained
  boundaries before creating abstractions or helpers.
- Update decision-rich docstrings alongside the behavior they explain; a learner
  should not need old issue history to discover the maintained reason or limitation.
- Keep business-significant behavior visible. Do not hide a short direct workflow
  behind pass-through layers, interfaces without a current boundary need, or files
  created only to make the design look extensible.
- Do not add production dependency injection solely to make a test deterministic.
  Inject nondeterminism only when controlling it demonstrates a business rule; otherwise
  assert observable properties or control it at an existing adapter boundary.
- Stop before edit-scope expansion, an undeclared dependency or migration, an
  undeclared public contract change, or an uncertain destructive or external
  operation.
- Stop after three attempts against the same failure signature. Trivial typo or
  import corrections do not count.
- A credible critical security or data-loss risk is the only reason to stop the
  scoped work immediately and report an adjacent finding.

### 5. Format and verify

- Format only task-owned files. A repository-wide formatter requires an explicit
  formatting task; linting and tests may inspect the whole repository.
- During implementation, run the smallest relevant check only when it guides the
  next change. Batch coherent edits; do not run the complete suite after each
  small modification.
- Once implementation is coherent, run every repository-required formatter
  check, linter, static check, test, and required build or runtime case. If this
  pass exposes a defect, use the focused failing check while fixing it, then run
  one final complete validation.
- Do not hide warnings or replace runtime evidence with a weaker static check.
  Report any check that could not run and never claim it passed.
- Take the final scope snapshot after verification. Take an additional snapshot
  only after a broad command may have created tracked changes or a failure
  suggests unexpected workspace changes. Targeted edits do not require one.
- Review task-owned staged, unstaged, and untracked content. Start with changed
  names and use bounded sections for diffs over 60 lines.
- Verify touched docstrings against current source and canonical docs. They must state
  the important reason or limitation without promising a stronger guarantee.

Save large command output to a task-specific temporary log:

```bash
discordia_log="$(mktemp /tmp/discordia-check.XXXXXX.log)"
<command> >"$discordia_log" 2>&1
discordia_status=$?
rg -n "error|failed|panic|TS[0-9]+|E[0-9]+|FAILED" "$discordia_log" | head -n 40
exit "$discordia_status"
```

Report the exact command, exit code, result, and what it proves. On failure,
report only the first causal error and affected path or test. If oversized output
enters context, retain its first 20 and last 10 lines and continue from the log.

### 6. Handoff

Report the completed outcome, acceptance criteria, changed files, commands and
results, sensitive or deployment impact, preserved unrelated changes, skipped
checks, blockers, and remaining risks. Keep the report bounded and never include
secrets.

For every completed issue, explicitly list the environment variable names that
the team must add or change, with their purpose and required configuration but no
secret values; state "None" when there are no such variables. Report the number
of new migrations and their repository for each affected repository, or state
"None" when no migrations were added. When either exists, remind the user to
tell the team which environment variables to configure and how many migrations
were added in each repository. Match the conversation's language in that reminder,
for example: "Remember to tell the team to add these environment variables and
run these new migrations in repository X."
