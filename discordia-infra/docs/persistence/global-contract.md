# Global contract

[Persistence index](../persistence-design.md)

| Concern | Approved decision |
| --- | --- |
| IDs | Owner-generated UUID v4; PostgreSQL `uuid`, MongoDB standard BSON UUID representation, canonical UUID strings in transport. Immutable and never reused. |
| Time | UTC instants: PostgreSQL `timestamptz`, MongoDB BSON Date, ISO 8601 with `Z` in transport. Explicit versions or sequences establish causal order where required. |
| Naming | English, `snake_case`, plural tables/collections, `<entity>_id` references; named `pk_`, `fk_`, `uq_`, `ck_`, and `ix_` objects. |
| Ownership | No cross-database queries or foreign keys. External references use stable IDs and versioned contracts. Any projection documents its owner and update policy. |
| Deletion | Entity-specific policies; suspension preserves data. Required permanent deletion propagates reliably to affected owners. No universal soft-delete field. |
| Audit | Record actor, target, action, and time for operations requiring traceability. Business records belong to their service; operational diagnostics belong in Datadog. No generic audit framework. |
| Transactions | One local business operation per transaction. Constraints enforce invariants; locks or conditional writes resolve races. No distributed transactions. |
| Idempotency | Prefer natural uniqueness; explicit stable request/event IDs where duplication has consequences. Durable publication for required asynchronous effects; duplicate- and reorder-tolerant consumers. |
| Sensitive data | Adaptive password hashes; hashed verification tokens; secrets outside Git/logs; only URLs and necessary metadata for externally stored media. |
| Migrations | Existing Alembic, Flyway, and MongoDB migration mechanisms. Immutable applied versions; execution before APIs, never automatic schema creation at startup. Prefer forward correction over destructive rollback on populated databases. |
| Identities | Separate administrator, migration, and runtime credentials per service; minimum privileges. No network connections on module import; process-owned pools/clients and operation-scoped sessions. |

Database ownership: Users, Servers, and Notifications use PostgreSQL; Communications uses MongoDB.
Communications does not persist WebRTC signaling or transport/store media.
