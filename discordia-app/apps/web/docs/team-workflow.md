# Web team workflow

Branches, commits, pushes, pull requests and CI follow the
[repository workflow](../../../../discordia-infra/docs/repository-workflow.md)
owned by Infra. The client working agreement is in the root
[CONTRIBUTING.md](../../../CONTRIBUTING.md). Neither is restated here.

Specific to this app:

- Run commands from the workspace root; see
  [implementation conventions](implementation-conventions.md#running-the-tooling)
  for the WSL rule.
- `npm run validate` must pass before a pull request. A change in
  `packages/shared` also requires the Android checks, because both clients
  consume it.
- Update [product coverage](product-coverage.md) in the same change when a
  feature is added, removed or deliberately left out.
- Do not claim a flow as verified unless it was exercised against a running
  Gateway; say which stack was used.
