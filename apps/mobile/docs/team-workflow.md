# Android team workflow

Branches, commits, pushes, pull requests and CI follow the
[repository workflow](../../../../discordia-infra/docs/repository-workflow.md)
owned by Infra. The client working agreement is in the root
[CONTRIBUTING.md](../../../CONTRIBUTING.md). Neither is restated here.

Specific to this app:

- Run commands from the workspace root; see
  [implementation conventions](implementation-conventions.md#running-the-tooling)
  for the WSL rule.
- `npm run validate` must pass before a pull request. A change in
  `packages/shared` also requires the Web checks, because both clients consume
  it.
- Update [product coverage](product-coverage.md) in the same change when a
  feature is added, removed or deliberately left out.
- State which kind of evidence backs a claim: unit tests, bundle export,
  emulator or physical device. Android is the required native target; a bundle
  export is not device validation.
