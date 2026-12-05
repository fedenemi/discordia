> English translation of [`0001-consolidate-service-boundaries.md`](0001-consolidate-service-boundaries.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR 0001: Use four business services

## Context

Users and Profiles would communicate constantly. Messaging and Voice would also
duplicate realtime connections, presence, and channel-access checks.

## Decision

Use Users, Servers, Communications, and Notifications. Users includes profiles;
Communications includes messaging and voice signaling. Datadog replaces an
Analytics service, and Monetization is outside the agreed scope.

## Alternatives

Keeping each capability as a service was rejected because it adds databases,
deployments, and failure modes without a current scaling or ownership need.

## Consequences

The gateway has four business upstreams. Users owns one PostgreSQL database and
Communications owns one MongoDB database. The project still uses Python, Kotlin,
SQL, and NoSQL as required.
