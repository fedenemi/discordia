# Discordia client context

## Shared policies

Before research or changes, read [Infra agent workflow](../discordia-infra/docs/agent-workflow.md).
Before source or executable configuration changes, also read [engineering standards](../discordia-infra/docs/engineering-standards.md).
For Git and CI work, read [repository workflow](../discordia-infra/docs/repository-workflow.md).
Infra owns these policies; the current user request defines the task boundary.

Read README.md and the relevant application's docs/architecture.md, docs/design.md,
docs/implementation-conventions.md and docs/backend-integration.md before changes.
Read CONTRIBUTING.md for workflow.

- Shared business logic and form state belong in packages/shared, imported as @discordia/shared.
- Web and Mobile own presentation, routes and platform integration; do not duplicate business rules there.
- Both clients use the real Gateway. Web's in-memory services are for tests and the development preview only.
- Only the Gateway may be called by clients. Do not invent backend contracts.
- Install dependencies from the root using npm workspaces and the root package-lock.json.
- Validate affected behavior and both builds when shared code changes.
- Android is the required native target; do not claim on-device validation from bundle exports.
- Follow the user's explicit commit, push and deployment instructions.
