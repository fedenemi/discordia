> English translation of [`0001-db-less-kong.md`](0001-db-less-kong.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0001: Run Kong without a database

## Context

Discordia needs one entry point for routing, authentication, and rate limiting.
Gateway configuration should be reproducible and should not add another
PostgreSQL database to operate.

## Decision

Run Kong in DB-less mode and keep its configuration in `config/kong.yaml`.
Disable the Admin API and use Kong's `local` rate-limit policy for the single
gateway instance. Counters stay in memory without an external counter store.

## Alternatives

Database-backed Kong adds a mutable control plane that the project does not
need. NGINX or a custom gateway would require more security-sensitive work from
the team.

## Consequences

Gateway changes go through Git and deployment. Runtime administration is not
available, and authentication policy still needs its own decision once the JWT
contract is defined. Rate-limit counters reset on restart and are not shared
between gateway replicas; horizontal scaling requires a new counter-coordination
decision. Login and recovery limits per IP and account remain separate
authentication-contract work.
