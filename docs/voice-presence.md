# Participantes en la navegación de canales

Web y Android observan los canales de voz del servidor abierto mediante un socket
independiente de la llamada. Compartimos protocolo, estado y resolución de nombres;
Web aporta sus subprotocolos de autenticación y Android su header Bearer.
Mirar participantes no pide micrófono ni concede permiso para entrar.

```mermaid
sequenceDiagram
    participant C as Web / Android (Shared)
    participant G as Gateway
    participant P as Communications
    participant U as Users
    C->>G: Abrir /ws con la sesión y enviar voice_watch
    G->>P: Observar canal (P consulta el permiso en Servers)
    P-->>G: voice_presence con los IDs actuales
    G-->>C: Lista completa del canal
    C->>G: HTTP: consultar nombres por user_id
    G->>U: Consulta autenticada
    U-->>G: user_id + name + avatar nullable
    G-->>C: Nombres para mostrar junto al canal
```

`voice_presence` reemplaza la lista de un canal. Sus `user_id` se consultan en
`POST /api/v1/users/profile-names` por lotes de hasta 50; cada conexión conserva su
`participant_id`. Una respuesta tardía no puede recuperar una lista retirada.
Los nombres desconocidos tienen una etiqueta neutra y los fallos permiten reintentar.
Identical snapshots do not repeat profile reads. Roster changes resolve only
unchecked current accounts; retry/reconnect refreshes metadata. Web additionally
uses the focus/re-entry/save policy below.

La navegación distingue carga, vacío, error y canal no disponible. Borra presencia
al desconectar o perder acceso; vuelve a observar tras reconectar, sin polling.
Android también cancela al perder foco o pasar a segundo plano. Más de 50 canales
de voz se recorren por grupos; los canales de texto permanecen visibles.

## Comprobación

`npm run validate` comprueba ambas interfaces, estado compartido, tipos y builds.
`bash scripts/assert-voice-presence-flow.sh` (eliminado en DIS-395 junto con la interfaz anterior) creaba un stack de prueba aislado con
Gateway, Users, Servers, dos Communications y RabbitMQ y ejecuta el cliente real.
El transporte con header nativo de esa prueba es una simulación en Node; no prueba
un Android físico. El script no modifica despliegues existentes ni borra volúmenes.

Véanse el [recorrido breve](../../for-me/07-voice/participantes-en-canales.md),
el [ADR del cliente](adr/0013-voice-presence-navigation.md) y el
[contrato de observadores](../../discordia-communications/docs/voice-protocol.md#authorized-observers).

## Profile summaries and Web freshness

The existing observer enriches current rosters with Users-owned names and nullable
avatar URLs, keyed by `user_id`. One attempt deduplicates account IDs across its
watched channels; HTTP batches contain at most 50 unique IDs. Sidebar rows and
pre-join/joined Web cards reuse those summaries. Temporary `participant_id` still
owns each connection and local audio controls; metadata cannot create participation.
While an account's lookup has not answered, its entry carries `namePending` and
the neutral label `Participante`; Web shows a name placeholder instead of a
label that reads as final. `Participante sin nombre` is kept for an account the
lookup completed without finding. Web names the user's own entries from the
profile the dock already loaded, so the user never waits for their own name,
even before presence lists them. Absent/failed photos use the shared
user-outline icon. The local participant has a separate `Vos` marker.

Web refreshes represented profiles on tab focus, view re-entry, reconnect and a
successful own-profile save, without polling. The refresh handle updates HTTP
metadata without another watch or media attempt. New roster identities resolve
only unchecked accounts; departure/withdrawal cancels obsolete reads and drops
unused cached identities. Successful missing/null responses clear old metadata;
transient failure retains prior successful values and existing name-error feedback.
Logout, login replacement and observer disposal discard the entire scope. Android
keeps its existing name presentation and native lifecycle.

## Verification evidence — 2026-10-18/19

`npm run validate` exited 0 on the final implementation: 1,690 Shared tests,
358 Web tests, 309 Mobile tests, formatting, lint, all TypeScript checks, the Web
production build, and Android/iOS bundle exports. Node 22.22.3 and npm 11.19.0
ran on a 609-file Windows validation copy whose SHA-256 hashes matched the
worktree with zero mismatches; `VITEST_MAX_WORKERS=2` bounded memory use.
The dependency audit also exited 0 with the existing pinned backport checks.
Warnings remain for the unchanged Mobile registration ref cleanup, Web bundle
chunk size, and Expo's NO_COLOR/FORCE_COLOR environment overlap.

Focused cases cover own/remote avatars, old-backend name-only responses,
unknown/null/failed images, full long names, cross-channel batch deduplication,
login/roster fencing, overlapping refreshes, committed edits superseding older
reads, chat reconnect with a retained draft, and unchanged voice-attempt identity.
The Users Ruff checks, 303 unit tests, eight PostgreSQL profile cases and the
real-Gateway profile lookup runner passed. For worktrees, run that runner with
`DISCORDIA_INFRA_ROOT` pointing to the maintained Infra checkout; it builds the
calling Users source while retaining Infra's other sibling service contexts.

After Docker data was cleared and disk space recovered, the runtime section of
Infra's `scripts/local-up.sh` rebuilt the task's Users/Web contexts and started a
healthy local stack. Its subsequent full Android APK stage was excluded from this
validation run. Users' complete PostgreSQL-enabled coverage run passed 390 tests
with 95.10% coverage; its two opt-in RabbitMQ cases passed separately. Alembic
`upgrade head` and `check` passed with no schema drift. Rebuilt Users and Web images
passed their CI runtime identity checks (`app` without pytest/Ruff, and `101`).

Two disposable browser accounts exchanged messages with loaded photos, restored
history after reload, and retained editing and logout behavior. Real authenticated
protocol clients supplied voice participants: browser cards and sidebar rows showed
their current names/photos, microphone state and departures, including the final
empty roster. An own-profile photo/name save refreshed mounted voice identities;
a long name retained its full accessible title while the sidebar truncated it.
Disposable database fixtures verified null and failed-photo fallbacks and recovery
after a valid URL returned. View re-entry refreshed current identities. Gateway
traffic inspection observed two unique IDs in a single refresh request; repeated
messages from an already represented author added no profile request.

The browser denied microphone access, so live browser media, joined-call controls
and autoplay recovery remain covered by automated tests rather than a completed
two-browser media walkthrough. The available browser controls did not produce an
observable native window-focus refresh; that trigger remains automated coverage.
Bundle exports are compatibility evidence, not an APK or device acceptance claim.
No runtime environment variables, dependencies or migrations were added.

Commands and results (from the owning repository root):

| Repository | Command                                                                                                                                                                                                                                       | Exit / evidence                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| App        | `npm run validate`                                                                                                                                                                                                                            | 0; 2,357 tests, formatting, lint, types, Web build and Android/iOS exports                                       |
| App        | `node scripts/audit-npm-vulnerabilities.mjs`                                                                                                                                                                                                  | 0; high-severity audit and existing backport regressions                                                         |
| Users      | `uv run ruff check .`                                                                                                                                                                                                                         | 0; lint                                                                                                          |
| Users      | `uv run ruff format --check .`                                                                                                                                                                                                                | 0; formatting                                                                                                    |
| Users      | `uv run pytest -W default --cov=app --cov-report=term-missing`                                                                                                                                                                                | 0; 303 passed, 89 integration cases skipped in this unit run                                                     |
| Users      | `USERS_AUTH_PRIVATE_KEY_PATH=/tmp/dis297-users-auth/private.pem RUN_POSTGRES_INTEGRATION_TESTS=1 TEST_DATABASE_ENV_FILE=/mnt/d/repos/discordia/discordia-infra/.env.test.example uv run pytest tests/integration/test_profile_postgres.py -q` | 0; eight PostgreSQL profile cases                                                                                |
| Users      | `DOCKER_CONFIG=/tmp/dis297-docker-config DISCORDIA_INFRA_ROOT=/mnt/d/repos/discordia/discordia-infra bash tests/integration/assert-profile-names-flow.sh`                                                                                     | 0; real Gateway admission, explicit IDs, current/minimal summaries, bounds, forged identity and logout rejection |

The PostgreSQL commands used the disposable `dis297-users-tests` Compose project;
its fixture signing key was generated with Infra's existing key preparation script.
On resume, run the full Users coverage command above with
`RUN_POSTGRES_INTEGRATION_TESTS=1`, the same `TEST_DATABASE_ENV_FILE` and signing key:
390 passed, two RabbitMQ cases skipped. Running
`uv run pytest tests/integration/test_recovery_rabbitmq.py -q` with both integration
flags enabled and `RABBITMQ_TEST_ENV_FILE` set to the same test environment passed
the remaining two cases. `uv run alembic upgrade head` and `uv run alembic check`
used that environment's unprefixed migration settings and exited 0. Runtime image
checks inspected `discordia-users:local` and `discordia-web:local`, and ran the
Users image with `sh -c '! command -v pytest >/dev/null && ! command -v ruff >/dev/null'`.
WSL Git `diff --check` passed in Users, App and the runtime-only Infra worktree.
The disposable test database/broker project, protocol clients, traffic observer
and browser tabs were stopped after verification; the local review stack remains.
