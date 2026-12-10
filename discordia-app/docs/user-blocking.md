# User blocking on Web and Android

DIS-316 adds one shared, Users-authoritative block client and platform-native
controls. DIS-365 reuses those controls from an existing direct conversation. A
signed-in user can open a server message author's or direct participant's contact
controls, confirm a block or unblock, and later find every own block in the profile
screen. Confirmed server and direct messages remain visible because blocking changes
new private contact only.

## Ownership and contract

App never persists a block relation. `packages/shared` calls the protected Users
routes through Gateway and reconciles every mutation with a read:

| Operation       | Request                                              | Successful response           |
| --------------- | ---------------------------------------------------- | ----------------------------- |
| List own blocks | `GET /api/v1/users/me/blocks?limit=50&cursor=<uuid>` | `200 { blocks, next_cursor }` |
| Read one state  | `GET /api/v1/users/me/blocks/{target_user_id}`       | `200 { blocked }`             |
| Block           | `PUT /api/v1/users/me/blocks/{target_user_id}`       | `204`                         |
| Unblock         | `DELETE /api/v1/users/me/blocks/{target_user_id}`    | `204`                         |

The adapter accepts only bounded, structurally valid responses and uses
`Cache-Control: no-store`. It obtains the current bearer from the shared session;
callers cannot choose a blocker identity. A logical session change aborts or
retires old reads. Access-token renewal for the same user and session remains
valid.

`UserBlocksProvider` holds presentation state only. Logical-session changes reset
only its block cache and retire pending operations; application descendants remain
mounted so session activation preserves authentication forms and navigation.
It rereads the target after every `204`, invalidates the own-block list after a confirmed change, reloads the
list after provider or logical-session replacement, and serializes duplicate target
operations. A timeout or lost write response is not treated as success and is
never replayed automatically. The interface instead offers a state check. A
profile-name lookup is optional; the authoritative user UUID remains visible so
an entry can always be found and unblocked.

The public contract is additive. Deployment order is Users DIS-314, the existing
Gateway Users route, Communications DIS-315 for direct-message enforcement, and
then App DIS-365. Private-call enforcement remains separate from this App slice.

## Web interaction

On a message written by another user, activate **Administrar contacto privado**.
The modal first reads the current state, explains the effect, and requires an
explicit **Bloquear** or **Desbloquear** confirmation. Escape, the backdrop, or
**Cancelar** closes it only while no mutation is pending. Keyboard focus enters
the modal, stays within its enabled buttons, and returns to the originating
message action.

Open the account profile to find **Usuarios bloqueados**. The paginated list
shows the optional display name, immutable user ID, block date, refresh control,
and the same unblock confirmation.

The confirmation opens its own native modal dialog in the browser's top layer,
including when Profile is already modal. A portal into the document body alone
would remain below Profile and its inert background. Native modality contains
keyboard focus; Cancel, Escape and backdrop activation dismiss only the
confirmation while no mutation is pending. Cancellation returns focus to the
originating action. Confirmed profile unblocking returns focus to the blocked-users
heading, which remains mounted while the authoritative list refresh removes the
old row. The confirmation releases only its own scroll lock so Profile retains
its modal lifecycle.

## Android interaction

On a message written by another user, open **Acciones del mensaje** and choose
**Bloquear o desbloquear usuario**. Android presents a native bottom sheet on a
phone and a centered sheet on wider layouts. Native Back, the scrim, and
**Cancelar** dismiss it only while no mutation is pending. Controls retain the
shared 48 dp minimum touch target.

The profile screen exposes the same **Usuarios bloqueados** list and confirmation
flow. Status and error text use live-region/alert semantics; headers, buttons,
modal containment, selectable UUIDs, wrapping rows, and scrollable sheet content
remain available to assistive technologies and enlarged text.

## Direct conversation integration

Web exposes **Bloquear o desbloquear** in the selected direct participant's header.
The button opens the existing native dialog, moves focus into the confirmation, and
returns focus to the header action after cancellation or completion.

Android exposes the equivalent 48 dp participant action in the direct header and
opens the existing native sheet. Native Back, the scrim, cancellation, pending
locking, enlarged text, and TalkBack semantics remain owned by that reusable sheet.

Neither platform disables the composer merely because the current user blocked the
participant. Users stores a directed relation: that choice prevents the participant
from initiating new private contact toward the blocker, but does not authorize App
to predict Communications' decision in the reverse direction.

When Communications returns neutral `not_found` for a new direct send, Shared keeps
the last confirmed history and the exact draft, clears only the failed attempt, and
shows contact-unavailable feedback. It never says that the recipient blocked the
sender. A later explicit send is permitted, so an authoritative unblock can restore
contact without remounting the conversation.

## Scope and failure behavior

- Blocking does not hide, delete, or prevent server-channel messages or server
  voice participation. The confirmation and success notice say this explicitly.
- App never exposes whether somebody else blocked the current user.
- There is no global user search, public profile, or locally maintained block
  directory. Existing message authors and the own-block list are the only entry
  points.
- Neutral errors do not expose provider details. A definite validation/session
  failure can be retried after correction; an uncertain write must be reconciled
  by a read before another command.
- Direct-message enforcement consumes Communications' neutral decision. App does
  not inspect Users state to predict whether an outgoing send will be accepted.
- Private calls remain outside DIS-365 even though the Users confirmation describes
  the broader block consequence.

## Verification

Repository validation:

```sh
npm run validate
```

Real Users-through-Gateway contract verification:

```sh
bash scripts/assert-user-blocks-gateway-contract.sh \
  ../discordia-infra/.env.test.example \
  ../discordia-infra/compose.test.yaml \
  ../discordia-users
```

The runner verifies the selected Users checkout, creates an isolated database and
keypair, starts real Users and Gateway, compiles the production Shared adapter,
checks state, idempotent block/unblock, private listing, directionality, invalid
targets, and missing-session behavior, and then removes its containers and
volumes.

On 2026-10-20 the Users-only runner exited 0 against Users feature tip
`595c1ad2f94e7d25d2f9080e5f326d70dec91bc7`, merged into `origin/dev` by
`20551dbbb9d00138a984d3c1127a98c13121e6c6`. The original DIS-316 App branch was
based on main `c677b907e7705fb62ea9080ebf1249cf491b074c`. DIS-365 instead starts from
the `dev` revision containing DIS-316 and DIS-360. Automated Shared, Web, and Android
interaction tests cover confirmation, cancellation, duplicates, neutral errors,
session replacement, reload/remount, pagination, uncertain reconciliation, direct
history retention, and rejected-draft retention. The explicit direct-message probe
also covers an established conversation, directed denial, reverse-direction contact,
unblock, and restored sending through compatible Gateway, Users, and Communications
services. Physical Android, spoken TalkBack, and browser screen-reader acceptance
remain separate manual checks.
