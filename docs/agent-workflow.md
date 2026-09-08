# Agent workflow

This is the shared workflow for agent work across Discordia repositories.
Repository documentation may add local constraints but cannot weaken it.

## Baseline

- Write source code, identifiers, comments, docstrings, configuration comments,
  commit messages, and repository documentation in English.
- Treat the user's current request and the approved Linear issue as the scope.
  Current source and configuration are the authority for existing behavior.
- Preserve all pre-existing staged, unstaged, and untracked work. Never discard,
  stash, stage, move, or rewrite user-authored changes.
- Do not add adjacent fixes, cleanup, redesign, dependencies, migrations, public
  contract changes, or services unless they are explicitly in scope.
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
- Read [Work templates](templates.md) only when creating or materially rewriting
  an issue or pull-request description.

### Progressive issue refinement

Planning subissues may start with the short scaffold in
[Work templates](templates.md#planning-subissue). Keep the parent's approved
outcome and acceptance criteria as the functional scope; optional clauses stay
deferred unless explicitly selected. Tests belong with their implementation.

An implementation request for a scaffold includes authorization to refine its
technical description within that scope. Inspect the current code and confirm:

- an observable outcome and acceptance criteria;
- matching repository labels, owners, and expected paths;
- constraints and explicit out-of-scope behavior;
- exact evidence for each acceptance criterion.

Resolve only contracts needed by the current work. Mark unknowns explicitly;
do not turn assumptions into agreed decisions or require the whole backlog to
be specified before implementation. Use related links for contract coordination
that permits parallel work; add blocking relations only for actual prerequisites
when the user has authorized dependency updates.

After implementation and verification, inspect up to two directly dependent,
unstarted issues in the same approved scope. This workflow also authorizes
targeted technical-description updates with confirmed contracts, useful paths,
verification evidence, and remaining questions. Preserve contributors' text;
leave active work alone. Keep status, assignee, priority, cycle, and estimates
unchanged. If there is no relevant new information, no update is needed.

Link canonical shared decisions instead of copying them into each issue. Do not
create new work, expand functionality, or start the next issue automatically.
Report which descriptions were refined and any unresolved dependency at handoff.
Close a parent only after its integrated acceptance criteria are verified and
the user has authorized the state change.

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

- Read the workspace instructions and the relevant documentation described
  above.
- Take one scope snapshot covering `git status`, staged and unstaged names, and
  diff statistics. Identify unrelated dirty paths without modifying them.
- Confirm the issue, affected repositories, expected base branch, and required
  verification.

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
- Call out dependency, migration, configuration, public contract, deployment,
  and cross-service impact explicitly.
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
