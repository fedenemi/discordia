# Platform status verification

This records local evidence and its limits; the [contract](contracts/platform-status-v1.md)
and [ADR](adr/0007-platform-status-ownership-and-polling.md) describe maintained behavior.

| Check | Result |
| --- | --- |
| Users `uv run ruff check .` and `uv run ruff format --check .` | Passed, exit 0 |
| Users `uv run pytest --cov=app`, real isolated PostgreSQL enabled | 608 passed, 3 unrelated RabbitMQ tests skipped; 95.59% coverage, exit 0 |
| Users focused PostgreSQL incident lifecycle | Passed, exit 0; concurrent replay, pagination, resolution, delete denial and retained-data rollback guard |
| Users `uv run alembic check` against migrated database | No schema drift, exit 0 |
| Gateway Docker build, `kong config parse`, `bash tests/run-unit.sh` | Passed, exit 0 |
| Real Gateway HTTP probe | Passed; authentication, forged staff rejection, publication race/conflict, resolution/replay and logout |
| Backoffice `npm run validate` | Passed, exit 0; 184 tests passed, 17 existing integration tests skipped |
| App web coverage suite, one worker | 626 tests passed, exit 0; earlier role-ordering focus failure passed focused and full serial reruns |
| App shared coverage suite | 2,756 tests passed, exit 0 |
| App format, lint and type checks | Passed, exit 0; one existing mobile effect-cleanup warning |
| App web build and Android/iOS bundle exports | Passed, exit 0 |
| App native test suite | 585 tests passed, exit 0; this is not on-device acceptance |
| Infra Compose validation and syntax checks | Passed, exit 0 |
| Infra Compose contracts and Python helper suites | Passed, exit 0; 17 Python tests |

Browser walkthrough used real Backoffice, Web, Kong, Users and PostgreSQL: reviewed
publication, ordinary-member notice/details, Gateway interruption with safe unavailable
and stale states, recovery, confirmed resolution and removal on a later read. The web
banner moved above the call panel after visual inspection found it could be covered.

The Compose fixture's Users image build was blocked by a denied `ghcr.io/astral-sh/uv`
pull. Runtime evidence therefore used the same Users source under local uv, with real
PostgreSQL and the built Gateway container. The maintained Users Dockerfile was not
changed; the full container-only assertion is still unverified in this environment.

No Android device/emulator was available. Native layout, foreground/background behavior
and accessibility still need on-device acceptance. Bundle exports do not establish it.
