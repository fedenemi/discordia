# Discordia Mobile context

Read the [workspace instructions](../../AGENTS.md) first, including the Infra
policies they identify. Then read:

1. [Workspace setup and shared logic](../../README.md)
2. [Platform architecture](docs/architecture.md)
3. [Product coverage](docs/product-coverage.md)
4. [Platform design](docs/design.md)
5. [Implementation conventions](docs/implementation-conventions.md)
6. [Backend integration](docs/backend-integration.md) when touching transport
7. [Team workflow](docs/team-workflow.md) for branches, commits and pull requests

This directory owns React Native components, native styles and Expo Router routes.
Business rules, types, validation, form state, mock services and session state
belong in `../../packages/shared`, imported as `@discordia/shared`.
Do not copy shared behavior into platform screens or import the other UI.

`docs/maqueta mobile.pdf` is a visual reference, not implementation evidence.
The current authentication flow is simulated; do not enable a real backend,
add dependencies or introduce contracts without an authorized task.
Run commands from the workspace root. Follow explicit user limits on testing,
emulators, commits, pushes and deployment.
