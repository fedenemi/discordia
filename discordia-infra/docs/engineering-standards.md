# Engineering standards

These shared guardrails express SOLID, DRY, and YAGNI as concrete engineering
decisions rather than an acronym checklist. Automated checks should prevent new
violations without forcing unrelated cleanup into a feature pull request.

## Design

- Discordia is an educational project. Prefer direct, readable code that exposes why
  a rule exists over architecture intended for hypothetical scale, teams, providers,
  or implementations.
- Keep each module and class focused on one cohesive responsibility. Split code
  when it has independent reasons to change, not merely because it is long.
- Choose the simplest design that satisfies current acceptance criteria. Do not
  build extension points, generic frameworks, or speculative use cases.
- Reuse an abstraction when code represents the same business rule or contract.
  Do not couple coincidentally similar behavior only to remove duplication.
- Keep interfaces small and defined by consumer needs. Introduce a port for an
  external boundary, a second current implementation, or business-significant
  nondeterminism that tests must control. Test convenience alone does not justify
  production indirection, and an interface for every internal class adds no value.
- Keep one contract for one capability. Do not duplicate structurally equivalent
  protocols across use cases; share the existing contract when the semantics match.
- Do not inject factories for ordinary UUIDs, containers, or data objects solely to
  obtain predictable test values. Prefer asserting relevant properties or controlling
  the existing persistence or external adapter. Inject a clock, random source, or ID
  issuer only when its behavior is itself part of the rule under test.
- Keep closely related code in one discoverable module until it has genuinely
  independent responsibilities. Do not split files in anticipation of future growth.
- Transport delegates to application services. Business rules do not live in
  routers, controllers, persistence adapters, or external-client adapters.
- Application and domain code depend on contracts, not concrete databases,
  queues, HTTP clients, or provider SDKs. Infrastructure implements those
  contracts.
- Hand-written source and configuration files stay at or below 1,000 physical
  lines. Production functions and methods stay at or below 50 physical lines.
- Do not satisfy these limits with empty wrappers, arbitrary file splitting, or
  abstractions without a concrete owner and use case.
- Structural simplicity must not remove required input validation, authorization,
  secret handling, transaction atomicity, retry semantics, or concurrency protection.
  Simplify the architecture around those guarantees, not the guarantees themselves.

Generated files, dependency lockfiles, and vendored code are excluded from the
file limit. Generated files, migrations, and tests are excluded from the
function limit. Additional exceptions must be narrow and enforced consistently.

## Services and boundaries

- A service owns its business rules and data. Other services do not import its
  internals or query its database directly.
- Use explicit, versioned HTTP or event contracts between services. Avoid chatty
  synchronous chains; repeated back-and-forth calls signal an ownership problem.
- The gateway owns routing and edge policy, not business logic, domain
  authorization, or response aggregation.
- Database sessions and request-scoped resources are never global. Importing a
  module must not open a network connection, run a migration, or create schemas.
- Add a service or external dependency only when ownership, operational cost,
  and failure behavior justify it.
- Reuse maintained modules, repositories, clients, and contracts before adding
  another path to the same behavior.

## Data and configuration

- Application persistence uses the owning service's repository and ORM or
  maintained database API. Handwritten SQL requires a concrete correctness or
  performance need, remains isolated in persistence, and has focused tests.
- Treat query performance as correctness. Avoid unbounded operations, N+1
  access, and assumptions based on development-sized data. Add pagination and
  indexes when the access pattern requires them.
- Scope transactions to one operation. Define ordering between commits, event
  publication, and external side effects so retries cannot duplicate or lose
  work silently.
- Version schema, index, and data changes and run them outside normal application
  startup.
- When adding a migration, review schema-aware readiness checks and update the
  expected revision and required objects when applicable. Verify that readiness
  accepts the migrated schema and rejects missing or incompatible schemas.
  Never modify an applied migration.
- Keep one validated source of configuration. Client variables never contain
  secrets, and server secrets have no committed defaults.
- In committed example environment files, explain each variable or cohesive group
  with adjacent comments. State ownership and purpose, units or accepted values,
  and security or deployment caveats where they are not obvious; placeholders must
  never be usable secrets.

## Security and errors

- Validate untrusted input at the transport boundary. Authorization remains in
  the service that owns the resource; client or gateway checks do not replace it.
- Return stable, safe client errors. Never expose stack traces, internal
  exceptions, raw upstream failures, credentials, or private provider details.
- Handle expected failures explicitly. Do not swallow exceptions or catch them
  broadly unless a process boundary must translate, log, or clean up first.
- Preserve causes when translating errors. Log enough operation context to
  diagnose failures without authorization headers, sensitive payloads, secrets,
  or unnecessary personal data.
- Treat bounded timeouts, cancellation, resource cleanup, partial failure, and
  retry safety as part of every external operation's contract.

## Contracts and reliability

- HTTP schemas, event envelopes, and maintained generated types are transport
  authority. Validate untrusted data at runtime even when static types exist.
- Update direct consumers with a contract change. Implementations must preserve
  the documented success, error, authorization, and lifecycle behavior.
- Preserve user and community isolation, moderation and audit behavior,
  idempotency, ordering, concurrency, and secret handling wherever affected.
- Retryable commands and consumers use stable identifiers and explicit duplicate
  behavior. Never assume a queue, network, or client delivers exactly once.

## Python documentation

- Follow PEP 257 and use triple double quotes.
- Add a module docstring when a file owns an architectural responsibility. Give a
  reader unfamiliar with the code enough context to understand when the module is
  used, what responsibility belongs there, how it relates to adjacent layers, and
  any important external boundary. A compressed architectural slogan is not enough.
- Document public classes and protocols, plus decision-bearing functions and private
  helpers. Decision-bearing code includes security, transactions, ownership,
  concurrency, idempotency, retries, failure handling, and deliberately limited
  guarantees.
- A decision-rich docstring answers the relevant questions below. Use multiple
  paragraphs or a short list when that is what the explanation needs; brevity does
  not outrank teaching the decision.
  - What responsibility does the symbol own, and where is the adjacent boundary?
  - Why does this design exist, and what concrete risk makes an apparently simpler
    design unsafe or insufficient?
  - Where do ownership, lifecycle, and transaction boundaries begin and end?
  - What security, privacy, or trust assumptions apply, and what would exposure of
    sensitive data permit?
  - Which invariants, idempotency, concurrency, ordering, retry, and failure semantics
    must callers or maintainers preserve?
  - Which tempting guarantees does the implementation intentionally not provide?
- For example, `"""Store recovery publication data."""` is weak. A strong
  `RecoveryPublication` docstring explains that the database row stays locked because
  the schema has no lease, the payload remains encrypted because disclosure permits an
  account reset until expiry, broker confirmation does not prove email delivery, and
  the confirm-before-commit window requires stable IDs and consumer deduplication. The
  maintained source and recovery-publication ADR remain authoritative for those claims.
- One line is appropriate only for genuinely obvious symbols. Do not add filler,
  narrate syntax, duplicate issue history or ADRs, make unexplained guarantees, or add
  mechanical verbosity.
- Keep claims synchronized with source and canonical docs. Infrastructure adapters
  must explain external I/O, resource ownership, timeouts or confirmations, retries,
  and credential handling where relevant.
- `Args`, `Returns`, and `Raises` are optional and must add meaning beyond the
  signature. Never place secrets or credential-bearing examples in docstrings.
- Exempt empty `__init__.py`, generated migrations, trivial entrypoints, obvious
  data-only transport shapes, accessors, and clear tests.

## Architecture documentation

- Read [System architecture](system-architecture.md) before changing service
  ownership, communication, events, gateway behavior, or platform dependencies.
- Keep diagrams beside the contract they explain: system views in Infra and
  service internals in the owning service. Update the canonical diagram with its
  boundary; syntax validation cannot detect semantic staleness.
- Update the smallest maintained document when durable behavior, setup,
  configuration, contracts, or architecture changes. Do not record issue history.
- Add a short ADR only for a decision with a meaningful alternative and a
  consequence the team must remember.
- A cross-repository change names every owner, contract, direct consumer, and
  verification path without making one repository own another's behavior.
