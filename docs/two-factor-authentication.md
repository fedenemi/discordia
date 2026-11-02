# Web and Android two-factor authentication

Web and Android configure and use the Users-owned TOTP contract only through
Gateway. Both presentations use the same Shared models, validation, transport and
state. The client generates the QR locally from the provisioning URI; it never
sends that URI to a QR service.

## Ownership and request flow

```mermaid
sequenceDiagram
    participant Person
    participant App as Web or Android
    participant Gateway
    participant Users

    Person->>App: Start 2FA from Profile / Security
    App->>Gateway: POST /api/v1/users/me/two-factor/totp + access token
    Gateway->>Users: Trusted authenticated request
    Users-->>App: otpauth URI + expiration
    App->>App: Render local QR and accessible manual key
    Person->>App: Enter current TOTP code
    App->>Gateway: POST .../totp/confirmation
    Users-->>App: Recovery codes (one response only)

    Person->>App: Submit email and password later
    App->>Gateway: POST /api/v1/users/sessions
    Users-->>App: 202 opaque challenge, no session
    Person->>App: Enter TOTP or recovery code
    App->>Gateway: POST /api/v1/users/sessions/two-factor
    Users-->>App: Ordinary session
```

Users owns secrets, code validity, challenge expiry, persistent attempt limits,
single-use recovery and session creation. Gateway owns exact public-route
admission, trusted-header replacement, body and IP limits, and zero retries. The
App does not infer either service's decisions.

## Ephemeral security boundary

The opaque login challenge is captured by an in-memory completion function. UI
code receives only that function and its expiry, so it cannot append an email or
persist the challenge. A `202` password response never updates the active session;
only a valid `201` response from final 2FA verification does.

The provisioning URI, manual secret, entered TOTP, recovery codes and challenge
are not written to `localStorage`, `sessionStorage`, AsyncStorage, SecureStore,
logs or metrics. Reloading Web, closing Mobile, cancelling, logging out or changing
the logical session unmounts the flow and discards those values. Profile state is
then read again from Users. Access and refresh-token handling remains unchanged.

Recovery codes are shown only from the confirmation response. The screen tells the
person to copy them outside Discordia and makes each value selectable. After a
recovery-code login, the UI says that the code has been consumed and recommends
renewing the list; DIS-331 does not add regeneration.

## Accessible interaction

- Profile exposes **Autenticación en dos pasos** under **Seguridad** on both
  platforms. Activation can be cancelled before confirmation.
- The QR has an accessible name and is paired with a selectable manual key, which
  supports screen readers and enrollment on the same phone.
- TOTP inputs request a numeric keyboard and exactly six digits. Recovery-code
  mode remains an explicit radio choice and accepts the published opaque format.
- Pending mutations disable controls and duplicate presses. Authoritative and
  uncertain failures remain distinct; an uncertain mutation never changes the
  visible enabled state.
- Web moves keyboard focus to the new login step. Android announces the challenge
  and recovery-code result. Controls retain at least 44 CSS pixels or 48 dp and
  layouts wrap under narrow widths or enlarged text.
- Desactivation requires an explicit second step and the current password. An
  incorrect password leaves 2FA visibly active.

## Verification and integration revisions

Repository validation covers parsing, invalid responses, error taxonomy,
duplicate requests, account replacement, challenge loss, both login factors,
one-time recovery presentation and Web/Mobile interaction.

The disposable real-contract runner uses the production Shared clients with both
credential-delivery modes:

```sh
bash scripts/assert-two-factor-gateway-contract.sh \
  ../discordia-infra/.env.test.example \
  ../discordia-infra/compose.test.yaml \
  ../discordia-gateway \
  ../discordia-users
```

On 2026-10-22 it passed against Users DIS-329 at `f7cf787` and Gateway DIS-330 at
`044652b`: setup, TOTP, no premature session, recovery consumption/replay,
desactivation and later password-only login passed for Web cookie and Android body
delivery.

An Expo export proves bundle generation, not installed-device behavior. An Android
APK still needs an installed walkthrough for QR rendering, same-phone manual setup,
numeric keyboard, 200% text and TalkBack. A browser walkthrough should also confirm
keyboard focus, selection/copy and reload loss. Evidence must not contain a real
secret, TOTP, recovery code, challenge or session credential.

DIS-331 adds one client dependency, `qrcode`, for local matrix generation. It adds
no environment variable, application migration, backend endpoint or durable client
record. Deployment requires the compatible Users DIS-329 and Gateway DIS-330
contracts before exposing the UI.
