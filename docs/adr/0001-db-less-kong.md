# ADR 0001: Run Kong in DB-less mode

- Status: Accepted
- Date: 2026-09-04

## Context

Discordia requires one public entry point for HTTP and WebSocket routing, token
validation, and rate limiting. Gateway policy must be reproducible in local and
deployed environments without becoming another source of business data.

## Decision

Use Kong Gateway OSS 3.9.3 in DB-less mode. Store routes and plugins in a
declarative YAML file, disable the Admin API, and use Redis only for distributed
rate-limit counters.

## Alternatives

- Database-backed Kong adds another PostgreSQL lifecycle and mutable control
  plane without a current requirement for runtime administration.
- NGINX can proxy traffic efficiently but would require more custom work for
  authentication and distributed rate limiting.
- Implementing a custom gateway would duplicate mature proxy behavior and
  increase the security-sensitive code owned by the team.

## Consequences

- Gateway changes are reviewed and deployed as immutable configuration.
- Each replica receives the complete configuration at startup.
- Runtime configuration through the Admin API is unavailable by design.
- JWT and route-specific rate-limit policies require follow-up ADRs once their
  contracts are known.

