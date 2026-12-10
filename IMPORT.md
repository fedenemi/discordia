# Import notes

This is a standalone portfolio archive of the Discordia university group
project. It is not a GitHub fork or a replacement for the original repositories.

## Snapshot

All eight repositories visible in the `discordia-is2` organization were fetched
on December 10, 2026. The displayed folders contain each repository's fetched
`main` tree. Exact commits and tree hashes are recorded in [SOURCES.json](SOURCES.json).

The source repositories exposed **734 branches**, **no tags**, and **5,829 unique
commits reachable from those refs**. Branches are preserved under
`archive/<repository>/<original-branch>`. The naming convention for future source
tags is `archive/<repository>/<original-tag>`.

The import uses `git subtree add` without `--squash`. Each imported `main` tip
becomes an ancestor of the combined `main`; original commits are not rewritten.
Authors, commit messages, timestamps, signatures stored in commits, and original
commit IDs are preserved. Import and documentation commits are new commits by
the archive owner. Preservation of a signature does not itself verify it.

An archived branch still has files at their original root. Only this
repository's `main` arranges components into sibling folders. This distinction
also means that filtering the combined history by a prefixed file path may not
show all older commits. For original file history, use its archived branch:

```bash
git log origin/archive/discordia-users/main -- app/modules/identity
git show origin/archive/discordia-servers/main:README.md
```

Do not push `archive/*` branches back to the team repositories. There is no
automatic synchronization, deployment, or upstream pull request from this copy.

## What is not included

- GitHub issues, pull-request discussions, review comments, Actions run results,
  repository secrets, and settings from the source repositories.
- Release attachments, APK downloads, database contents, or hosted assets that
  were not committed to Git.
- Deleted or inaccessible remote branches, hidden pull-request refs, reflogs,
  and unreachable Git objects.
- Local uncommitted work, private environment files, dependency installations,
  and the workspace's personal presentation notes.

There were no Git LFS pointers or submodule configurations found in the fetched
history. This is a source/history archive, not a backup of the deployed system.

## Running the collected source

Component folder names and file trees are retained so sibling Compose contexts
and documentation paths continue to resolve. The component build systems remain
independent; this import does not introduce a shared package manager or rewrite
the architecture.

Repository-management scripts may still assume separate Git repositories or
the original organization. In the combined layout, `git rev-parse HEAD` inside
a component returns the archive commit, not its original source SHA. Use
`SOURCES.json` for the latter. Cross-repository checkout/ref assertions may need
separate standalone clones; they were not rewritten as part of the archive.

The original workflow files remain under each component's `.github/workflows`.
Archived standalone branches also retain root workflows, so Actions is disabled
at the destination repository. Do not enable it without reviewing those branches,
their checkout targets, and their external integrations. No source repository
workflow, collaborator, setting, or remote branch was changed.

## Import checks

- Every source branch and tag ref is compared with its namespaced destination
  ref, including exact Git object IDs.
- Each imported folder tree is compared with its source `main` tree.
- Each source `main` commit must remain an ancestor of the combined `main`.
- Git object integrity is checked with `git fsck --full`.
- Root documentation links and Compose configuration are checked separately
  from application runtime behavior.
- Gitleaks 8.30.1 scanned the fetched history with full redaction and inline
  allow comments ignored. It reported 21 matches. Review identified deterministic
  test vectors, invalid/test credentials, example placeholders, WebSocket
  handshake nonces, local payment-mock examples, and a PEM string constructed
  from a key generated at test runtime. No production credential was identified
  in that review. This is not a guarantee that the entire history is secret-free.

Application suites, a live deployment, and physical Android behavior were not
rerun merely to collect unchanged source trees. Historical results in component
docs describe their original revisions and environments.

## Before making this repository public

Keep it private until the team has agreed that its work can be published and any
university restrictions have been checked. Retain attribution and existing
notices; this import does not assign a new project-wide license.

Review **all archived branches and history**, not just the visible `main`
folders, for credentials, private endpoints, personal data, and material that
cannot be redistributed. Original commit metadata includes contributor names
and email addresses. Confirm the handling of those records before publication.
Review screenshots and demo data separately before adding them.

Changing visibility can make the repository, its contributors, and historical
commit messages discoverable. A private import is not a promise of permanent
invisibility, and GitHub or organization access/audit records are outside this
archive's control.
