> English translation of [`0005-capability-packages-inside-identity.md`](0005-capability-packages-inside-identity.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0005: Capability packages inside the identity boundary

- Status: Accepted
- Date: 2026-09-16
- Issues: DIS-102, DIS-112, DIS-146
- Amended by: [ADR 0006](0006-password-reset-consumption-en.md)
- Amends: [ADR 0002](0002-session-validation-refresh-and-revocation-en.md),
  [ADR 0003](0003-account-registration-en.md), and
  [ADR 0004](0004-password-recovery-request-acceptance-en.md)

## Context

Users is the service authority for account identity, credentials, sessions, and password
recovery. Early implementation kept those related concerns in one flat
`app/modules/identity` package and distinguished them with filenames such as
`registration_router.py` and `recovery_repository.py`.

That layout stopped communicating useful ownership once registration, session lifecycle,
and recovery each had their own application policy, transport, schemas, security rules,
persistence, and tests. Adding another prefixed file for every role would make the
identity directory an index of most of the service rather than a boundary a reader could
understand locally.

The problem is internal organization, not service ownership. These capabilities still
share account authority, security-version policy, database transactions, lock ordering,
and one Users deployment.

## Decision

`app/modules/identity` remains the bounded-context root. Business implementation is
grouped by capability below it:

```text
identity/
├── accounts/
│   ├── registration.py
│   ├── repository.py
│   ├── router.py
│   └── schemas.py
├── sessions/
│   ├── delivery.py
│   ├── lifecycle.py
│   ├── login.py
│   ├── repository.py
│   ├── revocation.py
│   ├── router.py
│   └── schemas.py
├── recovery/
│   ├── repository.py
│   ├── reset.py
│   ├── router.py
│   ├── schemas.py
│   ├── security.py
│   └── service.py
├── models.py
├── passwords.py
└── security.py
```

The package names communicate the primary reason code changes:

- `accounts` owns account creation and profile initialization. Future general profile
  behavior may become a sibling capability if its change pattern warrants it.
- `sessions` owns login plus the complete authenticated-session lifecycle. Login and
  lifecycle persistence remain together because they share account-first locking and
  mutable session state.
- `recovery` owns both request issuance and future reset consumption. Email delivery
  remains in Notifications.

`models.py` remains at the identity root because it is the one relational map used by
Alembic and by atomic operations that cross account, session, reset-token, and outbox
tables. Splitting ORM classes solely to mirror application packages would add import and
relationship indirection without changing database ownership.

`security.py` remains at the identity root because its Argon2 password processor,
refresh-credential adapters, and JWT issuer are concrete identity adapters reused when
both account registration and login establish sessions. Recovery-specific AES-GCM and
reset-token generation stay inside `recovery/security.py` because they have a distinct
consumer and key contract.

ADR 0006 later added `passwords.py` because registration and reset now enforce one
business policy, `recovery/reset.py` for the independently changing consumption use
case, and `sessions/revocation.py` so logout and reset cannot drift on the existing
session-revocation event contract.

### Dependency rules

- A capability may expose application contracts to another capability when the business
  workflow requires it. Registration deliberately creates an initial session, so
  `accounts` may use session contracts and session credential delivery.
- A capability router must not import another capability router. Reusable cookie/body
  delivery therefore lives in `sessions/delivery.py`.
- New recovery behavior belongs under `recovery`; new session behavior belongs under
  `sessions`; filename prefixes must not recreate a flat pseudo-namespace at the root.
- Code moves do not require compatibility forwarding modules inside this application.
  All internal imports and tests move to the canonical package path together.
- Creating a new package requires a current independent reason to change. A generic
  `shared` or `utils` bucket is not introduced.

## Alternatives rejected

- **Keep the flat identity directory:** minimizes one-time movement but makes every new
  capability increase unrelated navigation and naming noise.
- **Remove the identity root and make accounts, sessions, and recovery top-level
  modules:** saves one path segment but loses the explicit bounded context that owns
  shared account state and separates it from future Users capabilities.
- **Split accounts, sessions, and recovery into separate services:** creates distributed
  transactions and duplicated identity authority to solve a source-layout problem.
- **Organize globally by technical layer (`routers/`, `services/`, `repositories/`):**
  keeps same-role files together while scattering one business change across the tree.
- **Move every shared ORM or cryptographic type into a generic shared package:** creates
  a new junk drawer and obscures why code is shared.
- **Leave compatibility modules at the old import paths:** preserves no external API,
  doubles navigation choices, and lets new code continue using the obsolete structure.

## Consequences

- A reader can inspect one capability without scanning unrelated registration, session,
  and recovery files.
- Package paths are longer but encode ownership rather than filename prefixes.
- Registration's dependency on session establishment is visible and intentional.
- Shared database ownership and security adapters remain explicit at the identity root.
- The move changes no HTTP contract, database schema, migration, lock order, or security
  policy. Existing behavioral and PostgreSQL tests remain the verification authority.
- Future profile, reset-consumption, publisher, and cleanup work must choose a capability
  home instead of adding another flat identity file.

## Verification

Ruff verifies all canonical imports and formatting after the moves. Unit and API tests
exercise every capability through the application factory, including an OpenAPI
regression that preserves registration's existing schema component while giving
recovery a distinct invalid-email component. The PostgreSQL integration suite proves
that migrations, account/session locks, concurrent winners, rollback, and outbox
transactions behave identically through the new package paths.
