> English translation of [`0014-public-profile-visibility.md`](0014-public-profile-visibility.md). The Spanish version is the source of truth: if they differ, the Spanish version wins.

# ADR0014: Authenticated public-profile visibility

- Status: Accepted
- Date: 2026-11-10

## Context

DIS-24 requires another account's name, photo, description, effective activity
and communities in common, excluding email and private messages and making
suspended accounts unavailable. Existing batched names explicitly exclude bio;
own-profile results carry additional fields and cannot serve this operation.

## Decision

Add a distinct authenticated single-target public read in the existing profile
capability. Any valid session may resolve an explicit target, including when
there is no shared community. The stored bio becomes visible only through this
new public operation; batched summaries and own-profile contracts keep their
existing shapes. Return four detached public fields, never manual activity,
custom status, registration/email or credentials. A single minimal account/profile
projection lets the application admit only active accounts, with identical404
for missing/suspended targets and safe503 for dependency failure.

Servers owns its current membership intersection and Communications owns
observed effective presence. App combines the three explicit owner contracts
through Gateway. Users neither copies membership/presence nor queries those
services. Reads use no-store and introduce no write, migration or provider call.

## Alternative and consequences

Requiring a shared community would add an authorization dependency absent from
the accepted authenticated identity-directory model. It is not selected for the
public-profile criterion. This makes a saved description visible to authenticated
accounts without implying contact, shared membership or channel access. There
is no name search, private-data fallback or new anonymous directory.

Each owner returns a current operation snapshot, not a cross-service transaction
or revocation lease. Clients read the active public target first, stop when it
is unavailable, and retire data on logout, close or background. Images can fail
and require a presentation fallback. Deploy owner reads before App; rolling back
App leaves additive owner routes harmless. Zero migrations, new environment
variables and dependencies are needed.
