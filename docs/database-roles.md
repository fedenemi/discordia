# Database roles

Each service database has three identities. They are separate so an API cannot
change its schema or administer the database if its runtime credentials are
compromised.

| Identity | Used by | Access |
| --- | --- | --- |
| Administrator | Database bootstrap | Creates the database and scoped identities |
| Migration | One-off migration job | Creates and changes schema objects |
| Runtime | API and readiness checks | Reads and writes application data |

Credentials are owned per service and are never shared between Users, Profiles,
Servers, Notifications, and Messaging.

## PostgreSQL

Users, Profiles, Servers, and Notifications each have their own PostgreSQL database.

- The administrator initializes the database but is not available to migration
  tools or the API.
- The migration role owns the service schema and runs Alembic or Flyway. It is
  not a superuser and cannot create databases or roles.
- The runtime role can use tables and sequences but cannot create schema objects.

## MongoDB

Messaging uses identities scoped to `discordia_messaging`.

- The administrator is the local bootstrap account and is not passed to the API.
- The migration identity has `readWrite` and `dbAdmin` for data changes and
  index management.
- The runtime identity has only `readWrite`.

Only one Messaging migration job may run at a time because its runner does not
currently provide a distributed lock.

## Lifecycle

The database initialization scripts create or reconcile these identities when a
fresh database starts. Existing copied volumes require running the scripts once
manually, as documented in the main README.

The expected order is:

1. Start the database.
2. Run migrations with the migration identity.
3. Start the API with the runtime identity.

Production may provision the identities differently, but it must keep the same
separation. Administrator credentials must never be injected into API
containers.
