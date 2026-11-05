# TOTP two-factor deployment

Infra supplies the local configuration and integration evidence for the TOTP
capability owned by Users. Gateway exposes the public challenge-completion route,
but it never receives the seed-encryption key or decides whether a factor is valid.

```mermaid
flowchart LR
  operator["Operator / secret store"] -->|TWO_FACTOR_ENABLED<br/>TOTP_ENVELOPE_KEY_ID<br/>TOTP_ENVELOPE_KEY| users["Users"]
  users -->|encrypted seed, recovery digests,<br/>challenge digests| postgres[("Users PostgreSQL")]
  clients["Web / Android"] -->|2FA HTTP flow| gateway["Gateway"]
  gateway -->|trusted identity and request| users
  operator -. "no 2FA key" .-> gateway
  operator -. "no 2FA key" .-> clients
```

## Configuration contract

| Infra setting | Users runtime setting | Purpose |
| --- | --- | --- |
| `TWO_FACTOR_ENABLED` | `TWO_FACTOR_ENABLED` | Enables management and challenge verification after the schema and key are ready. |
| `TOTP_ENVELOPE_KEY_ID` | `TWO_FACTOR_ENCRYPTION_KEY_ID` | Selects the stable key that encrypted each stored seed. |
| `TOTP_ENVELOPE_KEY` | `TWO_FACTOR_ENCRYPTION_KEY` | Supplies exactly 32 random bytes encoded as unpadded Base64URL. |

Compose maps all three values only into the Users API. The migration job does not
need them, and Gateway, App, Notifications, Communications and Servers must never
receive them. `GATEWAY_SERVICE_CREDENTIAL` and
`DISCORDIA_BACKEND_SERVICE_CREDENTIAL` are the existing trusted ingress credential,
not TOTP encryption material.

Generate a dedicated local key without printing any other environment value:

```bash
python3 -c 'import base64,secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip("="))'
```

Store the result only in the ignored `.env` or the selected production secret
manager. Never reuse an access-token private key, internal Gateway credential,
password-recovery envelope key, Cloudinary secret or database password. Keep the key
stable across ordinary restarts and while any row references its key ID.

Fresh local environments created by `bash scripts/local-up.sh` receive a unique key
and enable 2FA. Existing `.env` files remain unchanged: add the three settings
explicitly after reviewing the rollout below. The committed examples keep the switch
off and the secret empty.

## Rollout order

1. Back up Users PostgreSQL according to the environment's normal process. Do not
   perform a destructive downgrade as a preparation step.
2. Provision a dedicated `TOTP_ENVELOPE_KEY_ID` and `TOTP_ENVELOPE_KEY` for Users,
   but keep `TWO_FACTOR_ENABLED=false`.
3. Apply Users migration `0005_two_factor_authentication`. Confirm that the migration
   job succeeds before allowing the Users API to start.
4. Deploy a Users revision containing DIS-329 and a Gateway revision containing
   DIS-330. Confirm Users readiness and Gateway's exact public route while the UI
   remains disabled.
5. Set `TWO_FACTOR_ENABLED=true` only on Users, recreate Users with the same key, and
   run the integrated assertion or an equivalent environment-specific smoke test.
6. Deploy or enable the DIS-331 Web/Android UI only after enrollment, TOTP login,
   recovery login and deactivation work through Gateway.

The feature switch is not a migration tool. Enabling with missing or malformed key
material prevents Users from becoming ready. Disabling it makes management and
challenge completion unavailable, while an account that already has 2FA still cannot
fall back to a password-only session.

## Verification

Validate both committed Compose models and key isolation:

```bash
docker compose --env-file .env.example -f compose.yaml config --quiet
docker compose --env-file .env.test.example -f compose.test.yaml config --quiet
bash scripts/assert-two-factor-compose-contract.sh .env.example compose.yaml
bash scripts/assert-two-factor-compose-contract.sh .env.test.example compose.test.yaml
```

Run the isolated real-service assertion with compatible Users and Gateway checkouts:

```bash
bash scripts/assert-two-factor-deployment.sh \
  .env.test.example compose.test.yaml \
  ../discordia-users ../discordia-gateway
```

The assertion creates an ephemeral keypair, TOTP key, Compose project and PostgreSQL
volume. It proves:

- migration `0005_two_factor_authentication` completes before Users is healthy;
- the seed is ciphertext and recovery codes are digest-only in PostgreSQL;
- enrollment survives a Users and PostgreSQL restart with the same key;
- enabled configuration without a key fails before readiness;
- a disabled deployment preserves rows and does not permit password-only fallback;
- TOTP login, one-use recovery login and password-confirmed deactivation work through
  real Gateway and Users processes;
- known passwords, seeds, codes, challenges, tokens and key material do not appear in
  captured service logs.

The runner removes only its own temporary containers and volume. It does not use or
delete normal development data.

## Rollback

If the client flow must be withdrawn, disable or roll back the UI first. Then set
`TWO_FACTOR_ENABLED=false` and recreate Users while retaining:

- migration `0005_two_factor_authentication` and its three tables;
- every encrypted configuration, recovery-code digest and outstanding challenge;
- every key ID and encryption key still referenced by stored configurations.

Do not run the migration downgrade: it deletes 2FA configurations and recovery
codes. Do not clear or rotate the key as a rollback shortcut. Accounts with active
2FA remain protected from password-only session creation while verification is
unavailable. Restore the compatible Users/Gateway revisions and the same key before
re-enabling the switch and UI.

Automated key rotation and production secret-manager selection are outside DIS-332.
