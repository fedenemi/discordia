# ADR 0001: Use peer-to-peer WebRTC

## Context

Voice calls will have at most seven participants. Running LiveKit would add
another service and deployment for a scale we do not expect.

## Decision

Use peer-to-peer WebRTC. Communications handles authentication, permissions,
and signaling over WebSockets. Media travels directly between clients.

## Alternatives

LiveKit and a self-hosted SFU were rejected because of their additional
infrastructure and operational cost.

## Consequences

The system is simpler, but mesh calls do not scale well. Internet clients may
still require STUN/TURN for reliable connectivity.
