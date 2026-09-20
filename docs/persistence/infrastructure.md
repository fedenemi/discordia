# Persistence infrastructure

[Persistence index](../persistence-design.md)

[Infra README](../../README.md) contains setup, ports and test commands.
[Database roles](../database-roles.md) defines grants; this page records the
operating constraints for the four owning services.

## Startup and identities

```mermaid
flowchart LR
    database[Database reachable] --> bootstrap[Scoped identity / replica-set bootstrap]
    bootstrap --> migrations[Owning service migration job]
    migrations --> api[Owning service API]
    dependencies[RabbitMQ and Mailpit healthy] --> notifications[Notifications API]
    rabbit[RabbitMQ healthy] --> communications[Two Communications APIs]
    migrations --> notifications
    migrations --> communications
```

Each API waits for its successful migration job. Jobs are finite and fail closed;
a failed prerequisite blocks its owner. Rerun owning bootstrap/migration jobs when
schema or migration images change. Imports and API startup never create schemas.
MongoDB reachability allows bootstrap before primary election; bootstrap then waits
for a writable primary. Notifications requires broker/SMTP readiness. Both
Communications instances require RabbitMQ readiness for transient realtime fan-out;
their durable history remains available in MongoDB during a broker outage.

Each service has its own database and administrator/migration/runtime credentials.
Default names follow `discordia_<service>_{admin,migration,app}`; tests use
`discordia_<service>_test_{admin,migration,app}` and a separate `_test` database.
APIs receive runtime credentials only. Migration jobs receive migration credentials
and the nonsecret runtime-role name, never its password. Bootstrap validates existing
credentials/ownership before reconciling scoped grants; unexpected state stops it.

## Data and configuration

- Development uses external `discordia-local_<service>_postgres_data` volumes for
  Users/Servers/Notifications, `discordia-local_communications_mongodb_data` and
  `discordia-local_rabbitmq_data`. Create only missing volumes; never recreate them
  or run two database containers against the same volume. Tests use isolated tmpfs.
- Communications uses authenticated single-member development/test replica sets.
  Preserve existing set/member identities; never force reconfiguration. Keep separate
  ignored MongoDB keyfiles, generated without overwriting existing keys. This topology
  supports transactions, not high availability. One migration executor runs at a time.
- Host processes use loopback published ports; containers use Compose DNS. Local MongoDB
  clients use explicit replica-set/direct-connection settings; these are not production defaults.
- Keep `RABBITMQ_NODE_HOSTNAME` stable with a populated volume: it identifies persisted
  broker state. A rename requires a migration plan.
- `.env` and `.env.test` hold ignored independent credentials. Examples contain safe
  placeholders. Preserve working values; never print expanded secret-bearing Compose
  configuration. Spring requires explicitly supplied settings; it does not load dotenv itself.
- On WSL, enable Docker Desktop integration for the distribution and use the Linux
  Docker CLI/socket so repository bind paths resolve. See [Docker's WSL setup](https://docs.docker.com/desktop/features/wsl/).

## Readiness and change validation

`/livez` is dependency-independent. `/readyz` connects to the configured database
and checks the expected migration version and required tables/collections within a
deadline. It is not a complete schema or privilege audit. MongoDB also needs a writable primary. Notifications
checks PostgreSQL, RabbitMQ and SMTP; its broker probe uses a fresh bounded AMQP
handshake so a cached connection cannot hide an outage. Communications checks its
MongoDB schema/topology and current fan-out connection. Checks never repair schema.

Migration-sensitive changes include schemas, indexes, validators and grants.
Configuration-sensitive changes include identity mappings, keyfiles, topology,
bootstrap ordering, pool sizes and deadlines. Use new migrations for populated
schemas; rollback requires a corrective version or planned restore, never volume deletion.

For affected changes, verify example Compose configurations, fresh/repeated bootstrap
and migrations, allowed CRUD/denied DDL, readiness under dependency failure, and restart
with retained data. Service database suites require isolated settings; Notifications
requires Java 25 and Docker for Gradle/Testcontainers. Report missing dependencies
before changing the OS. These checks validate persistence, not future business flows.
