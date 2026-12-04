# Ownership transfers

DIS-211 adds the Web and Android client surface for a Servers-owned ownership
transfer. The clients call the authenticated Servers contract through Gateway;
they do not decide who may transfer a server, expose a direct Servers client, or
turn a visible control into authorization.

## Contract consumed

Server list and detail responses now include `owner_membership_id`. Shared
validates that value as a UUID and exposes it as `ownerMembershipId`, so both
platforms can show the current owner even when a display name is unavailable.

The shared Gateway adapter uses these existing Servers paths:

| Operation    | Request                                                                                      | Expected result                                                |
| ------------ | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Propose      | `POST /api/v1/servers/{server_id}/ownership-transfers` with `target_membership_id`           | `201` for creation or `200` for the exact replay               |
| Read pending | `GET /api/v1/servers/{server_id}/ownership-transfers/pending`                                | `200` with the visible request, or `404` as no visible request |
| Respond      | `PUT /api/v1/servers/{server_id}/ownership-transfers/{transfer_id}` with `decision: accepted | rejected`                                                      | `200` with the resolved request |

The accepted audit states are `pending`, `accepted`, `rejected`, and
`cancelled`. A pending row has no `resolved_at`; every resolved row has one.
Malformed identifiers, timestamps, or status/lifecycle combinations are not
shown as trustworthy transfer state.

`404` from the pending read is deliberately non-revealing. It becomes an empty
pending state rather than a client-visible distinction between an absent request
and one the active person cannot inspect. A `404` from a mutation remains an
unavailable request error. Servers remains responsible for authorization and for
the final lifecycle decision.

## Membership identity and visible behavior

Candidates come only from the current Servers roster and are selected by
`membershipId`. The current owner membership is excluded. A user that leaves
and rejoins has a new membership incarnation, so a remembered user ID, role, or
display name cannot replace the submitted membership ID. Users name enrichment
is presentation only: a failed lookup leaves the candidate visible with its
membership UUID.

Both platforms place the transfer entry under **Administrar servidor → Zona de
peligro**, immediately before **Eliminar servidor**. The entry remains available
to members so a pending recipient can accept or reject without management grants.
Closing the existing transfer dialog restores focus to that management entry.

Both platforms show the current owner membership and a pending request. The
current owner can page through eligible roster members, select one, and confirm
a proposal. Only the exact pending recipient sees confirmed accept and reject
actions. Other members can inspect the current owner or visible request but do
not receive response controls. Web restores focus to the entry control when the
dialog closes; Android exposes native accessible controls and returns focus to
the entry after close.

Accepting refreshes the server detail so the client observes the new
`ownerMembershipId`. Rejecting leaves the existing owner unchanged. This client
surface does not add public history, manual cancellation, role administration,
external-user selection, push notifications, a new Gateway route, or a new
event.

## Telling the recipient

A member who is offered a server must not have to open its settings to find
out. `OwnershipTransferOffersProvider` (Shared) keeps, for the whole login, the
pending requests addressed to the signed-in user, and each client words them in
a banner above the workspace (`features/admin/OwnershipOfferBanner.tsx`): who
offers which server, with **Rechazar** and **Aceptar**. A confirmed answer is
acknowledged with a toast and the banner leaves; an answer that failed or could
not be confirmed is reported as a persistent error, never resent, and the
pending request is read again, so the banner stays only while Servers still
reports the offer.

The owner learns about offers in three ways, all through the existing contract:

- At sign-in, and after every reconnection of the session socket, it reads the
  pending request of each server in the loaded server list.
- `server.ownership_transfer.changed`, which Servers addresses to the outgoing
  owner and the candidate with `data.server_id`, makes it read that server
  again. The event carries no state, so creation, rejection, cancellation and
  acceptance are all observed by that read.
- A change that arrives while a read is in flight triggers exactly one more.

The proposer keeps seeing the pending request in the transfer entry, which now
asks for a second, explicit confirmation naming the member and the server
before the proposal is sent.

Known limits. Servers has no read of the offers addressed to a user, so the
sign-in discovery costs one pending read per listed server and cannot see a
server on a page of the list that was never loaded; such an offer appears when
its live event arrives. A single Servers read (the pending-by-recipient index
already exists) would replace both. No push notification is sent for an offer.

## Failure and reconciliation rules

The adapter waits at most 15 seconds for each request. It never automatically
repeats a POST or PUT: a timeout or malformed mutation response may have reached
Servers. Such a result remains visible as uncertain until the person explicitly
refreshes the pending request or explicitly retries the captured action.

The panel keeps only one transfer observation for a server and logical login.
Changing the server, adapter, or logical session retires transfer, error, and
uncertain-operation state so late work cannot appear for another account or
server. Token renewal within the same login does not discard the observation.
Conflicts, invalid input, lost authority, already-resolved, and not-actionable
responses remain separate safe feedback states.

## Verification handoff

This document describes the current client source; it is not runtime evidence.
Documentation phase did not run tests, lint, type checks, builds, the real
Gateway runner, browser acceptance, or an installed Android acceptance. Those
checks belong to Verification.

The real contract runner must be started from the App repository root with a
Servers checkout that contains the DIS-210 ownership-transfer contract and its
probe:

```sh
bash scripts/assert-ownership-transfer-gateway-contract.sh \
  ../../../discordia-infra/.env.test.example \
  ../../../discordia-infra/compose.test.yaml \
  ../../DIS-210/discordia-servers-integrate
```

It creates an isolated Users, Gateway, and Servers stack; exercises the Shared
flow, invalid-session handling, and unavailable Servers handling; and removes
its temporary resources afterwards. Verification must additionally record the
App and Servers revisions, the tested Gateway endpoint, browser details, and
the installed Android APK/device or AVD. It must prove Web-to-Android and
Android-to-Web acceptance/rejection, refresh of the accepted owner, persistence
after reopening, ordinary-member non-actionability, external-user exclusion,
and a target that leaves before responding.

No ADR is added for DIS-211: the durable ownership and HTTP contract remain in
Servers, while this change only consumes it through the established Gateway
boundary.
