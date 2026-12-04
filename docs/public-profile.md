# Public profiles (DIS-24)

Web and Android open another account from a channel author's avatar/name, the
explicit member action beside role/contact actions, or the selected DM header.
The dialog displays only name, photo, description, effective activity and a finite
window of communities in common. The optional custom status is fetched through
the existing profile summary reader after the public profile succeeds. It shares
the dialog lifetime without blocking the profile or the common-server list.
Private account fields and messages are never
used as a fallback. Empty descriptions and confirmed empty common lists are
explicit. Suspended/missing targets show “Perfil no disponible.”; temporary
failures show retry, including a separate common-list retry.

Shared `profile/publicProfile*`, `gatewayPublicProfile` and `usePublicProfile`
own typed minimal copies, transport and view lifecycle. Gateway reads Users
first; only a ready target starts the Servers intersection and existing
`usePresence` observation. Unknown/unconfirmed presence shows “Estado no
disponible”; confirmed offline stays distinct. No manual activity preference is
read or inferred. The [canonical contract](../../discordia-infra/docs/contracts/public-profile-v1.md)
owns wire details and the [presence guide](activity-presence.md) owns observation.

Each owner request has an eight-second complete deadline and128KiB UTF-8 body
limit. Common pages have at most25 rows and replace the previous window. A final
empty continuation preserves the last nonempty window and removes the next
control; error clears the list and offers a fresh first-page retry. Opaque expired
membership cursors require that refresh. There is no polling or persisted cache.

The current target and primitive user/session IDs own all state. Closing,
logout, target replacement, teardown and background retire data and abort
requests; token renewal preserves the same login. Late completions from replaced
owners cannot populate a new view, even when a session object was mutated in
place. Foreground/focus reads fresh metadata. Web also closes on history/hash
navigation; native route changes close the modal. Optional trigger context lets
isolated existing renderers continue without loading configuration. Root
composition supplies transport inside the existing presence provider.

Web reuses the maintained dialog focus/exit lifecycle and avatar fallback;
Android reuses MotionModal, safe-area insets and native back dismissal. Controls
have44px minimum Web targets and48dp native targets; descriptions wrap at narrow
widths. No new dependency, production environment variable or migration is
required. Deploy Users/Servers owner reads before App. A missing owner route is
a retryable rollout failure for the common list; App rollback leaves additive
owner APIs intact.

Verification must distinguish Shared/presentation tests, Web/native build exports,
synthetic browser fixtures, real Gateway owner fixtures and installed Android
acceptance. A fixture's biographies, communities and screenshots are synthetic;
it does not prove a full live UI or physical-device behavior.
