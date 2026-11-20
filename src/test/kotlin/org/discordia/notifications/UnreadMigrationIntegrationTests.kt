package org.discordia.notifications

import java.sql.SQLException
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.health.SchemaHealthIndicator
import org.discordia.notifications.persistence.PostgresUnreadPublicationStore
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.boot.health.contributor.Status
import org.springframework.dao.DataIntegrityViolationException
import org.springframework.jdbc.datasource.DriverManagerDataSource

/** Clean install, additive upgrade, grants and readiness use actual PostgreSQL 17 catalog state. */
@Timeout(60)
class UnreadMigrationIntegrationTests {
    @Test
    fun cleanInstallCreatesFifteenTablesThroughV9AndRequiredIndexes() {
        UnreadPublicationDatabase().use { database ->
            database.start()
            assertEquals(
                setOf("1", "2", "3", "4", "5", "6", "7", "8", "9"),
                database.jdbc
                    .queryForList(
                        "SELECT version FROM flyway_schema_history WHERE success AND version IS NOT NULL",
                        String::class.java,
                    )
                    .toSet(),
            )
            assertEquals(
                TABLES,
                database.jdbc
                    .queryForList(
                        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name <> 'flyway_schema_history'",
                        String::class.java,
                    )
                    .toSet(),
            )
            val indexes =
                database.jdbc.queryForList(
                    "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'unread_publication_outbox'",
                    String::class.java,
                )
            assertTrue(indexes.containsAll(REQUIRED_INDEXES))
            val columns =
                database.jdbc
                    .queryForList(
                        "SELECT column_name FROM information_schema.columns WHERE table_name = 'unread_publication_outbox' AND table_schema = 'public'",
                        String::class.java,
                    )
                    .toSet()
            assertTrue(
                columns.containsAll(
                    setOf(
                        "scope_epoch",
                        "scope_revision",
                        "publication_id",
                        "published_revision",
                        "pending_since",
                        "attempt_count",
                        "next_attempt_at",
                        "dead_lettered_revision",
                        "dead_letter_checkpoint_seq",
                    )
                )
            )
            assertTrue(
                columns
                    .intersect(
                        setOf(
                            "message_body",
                            "message_id",
                            "read_sequence",
                            "read_count",
                            "unread_channel_ids",
                            "access_token",
                            "session_id",
                            "credentials",
                        )
                    )
                    .isEmpty()
            )
            assertEquals(0, database.migrate())
            assertEquals(
                Status.UP,
                SchemaHealthIndicator(database.dataSource, DatabaseProperties()).health().status,
            )
        }
    }

    @Test
    fun upgradeFromV1PreservesEveryOwnedTableAndCanBeReexecuted() {
        UnreadPublicationDatabase().use { database ->
            database.start("1")
            database.seedActivity()
            database.seedMembership()
            database.jdbc.update(
                "INSERT INTO channel_reads(membership_id, channel_id, server_id, read_sequence, read_at) VALUES (?, ?, ?, 6, now())",
                MEMBERSHIP,
                CHANNEL,
                SERVER,
            )
            val job = UUID.randomUUID()
            database.jdbc.update(
                "INSERT INTO recovery_email_jobs(source_event_id, reset_id, user_id, envelope_fingerprint, expires_at, next_attempt_at, created_at, updated_at) VALUES (?, ?, ?, decode(repeat('00', 32), 'hex'), now() + interval '1 hour', now(), now(), now())",
                job,
                UUID.randomUUID(),
                USER,
            )
            database.jdbc.update(
                "INSERT INTO email_delivery_attempts(attempt_id, job_id, attempt_number, status, started_at) VALUES (?, ?, 1, 'started', now())",
                UUID.randomUUID(),
                job,
            )
            database.jdbc.update(
                "INSERT INTO channel_deletion_acks(event_id, channel_id, server_id, received_at, updated_at) VALUES (?, ?, ?, now(), now())",
                UUID.randomUUID(),
                CHANNEL,
                SERVER,
            )
            val originals =
                TABLES.filterNot {
                        it == "unread_publication_outbox" ||
                            it == "server_deletions" ||
                            it == "notification_mutes" ||
                            it == "channel_mentions" ||
                            it == "notification_preferences" ||
                            it == "notification_history" ||
                            it.startsWith("push_")
                    }
                    .associateWith {
                        database.jdbc.queryForList(
                            "SELECT row_to_json(t)::text FROM $it AS t ORDER BY row_to_json(t)::text",
                            String::class.java,
                        )
                    }
            assertEquals(
                Status.DOWN,
                SchemaHealthIndicator(database.dataSource, DatabaseProperties()).health().status,
            )
            assertEquals(8, database.migrate())
            assertEquals(0, database.migrate())
            originals.forEach { (table, rows) ->
                assertEquals(
                    rows,
                    database.jdbc.queryForList(
                        "SELECT row_to_json(t)::text FROM $table AS t ORDER BY row_to_json(t)::text",
                        String::class.java,
                    ),
                    table,
                )
            }
            assertEquals(0L, database.pendingCount())
            assertEquals(
                Status.UP,
                SchemaHealthIndicator(database.dataSource, DatabaseProperties()).health().status,
            )
        }
    }

    @Test
    fun readinessRejectsMissingV2TableOrEitherRequiredIndexEvenWithPublicationDisabled() {
        UnreadPublicationDatabase().use { database ->
            database.start()
            val indicator = SchemaHealthIndicator(database.dataSource, DatabaseProperties())
            assertEquals(Status.UP, indicator.health().status)
            database.jdbc.update(
                "UPDATE flyway_schema_history SET success = false WHERE version = '2'"
            )
            assertEquals(Status.DOWN, indicator.health().status)
            database.jdbc.update(
                "UPDATE flyway_schema_history SET success = true WHERE version = '2'"
            )
            database.jdbc.execute(
                "ALTER TABLE unread_publication_outbox RENAME TO hidden_unread_publication_outbox"
            )
            assertEquals(Status.DOWN, indicator.health().status)
            database.jdbc.execute(
                "ALTER TABLE hidden_unread_publication_outbox RENAME TO unread_publication_outbox"
            )
            REQUIRED_INDEXES.forEach { name ->
                val definition =
                    database.jdbc.queryForObject(
                        "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ?",
                        String::class.java,
                        name,
                    )!!
                database.jdbc.execute("DROP INDEX $name")
                try {
                    assertEquals(Status.DOWN, indicator.health().status, name)
                } finally {
                    database.jdbc.execute(definition)
                }
                assertEquals(Status.UP, indicator.health().status)
            }
        }
    }

    @Test
    fun runtimeRoleHasOnlyDmlForOutboxAndCannotPerformDdlOrChangeMigrationHistory() {
        UnreadPublicationDatabase().use { database ->
            database.start()
            val store = PostgresUnreadPublicationStore(database.namedJdbc)
            val work = database.transaction { store.record(activityScope()) }
            val runtime =
                DriverManagerDataSource(
                    database.postgres.jdbcUrl,
                    "unread_runtime",
                    "disposable-runtime-password",
                )
            runtime.connection.use { connection ->
                connection.createStatement().use { statement ->
                    listOf("SELECT", "INSERT", "UPDATE", "DELETE").forEach { privilege ->
                        statement
                            .executeQuery(
                                "SELECT has_table_privilege(current_user, 'unread_publication_outbox', '$privilege')"
                            )
                            .use { rows ->
                                assertTrue(rows.next())
                                assertTrue(rows.getBoolean(1), privilege)
                            }
                    }
                    listOf("TRUNCATE", "REFERENCES", "TRIGGER").forEach { privilege ->
                        statement
                            .executeQuery(
                                "SELECT has_table_privilege(current_user, 'unread_publication_outbox', '$privilege')"
                            )
                            .use { rows ->
                                assertTrue(rows.next())
                                assertFalse(rows.getBoolean(1), privilege)
                            }
                    }
                    statement
                        .executeQuery(
                            "SELECT scope_revision FROM unread_publication_outbox WHERE publication_id = '${work.publicationId}'"
                        )
                        .use { rows ->
                            assertTrue(rows.next())
                            assertEquals(1L, rows.getLong(1))
                        }
                    assertEquals(
                        1,
                        statement.executeUpdate(
                            "INSERT INTO unread_publication_outbox(change, server_id, channel_id, scope_epoch, scope_revision, publication_id, occurred_at, published_revision, pending_since, attempt_count, next_attempt_at) VALUES ('channel_activity', '$SERVER', '${UUID.randomUUID()}', '${UUID.randomUUID()}', 1, '${UUID.randomUUID()}', now(), 0, now(), 0, now())"
                        ),
                    )
                    assertEquals(
                        1,
                        statement.executeUpdate(
                            "UPDATE unread_publication_outbox SET attempt_count = 1 WHERE publication_id = '${work.publicationId}'"
                        ),
                    )
                    assertEquals(
                        1,
                        statement.executeUpdate(
                            "DELETE FROM unread_publication_outbox WHERE publication_id = '${work.publicationId}'"
                        ),
                    )
                    listOf(
                            "CREATE TABLE runtime_ddl_denied(id integer)",
                            "CREATE TEMP TABLE runtime_temp_denied(id integer)",
                            "ALTER TABLE unread_publication_outbox ADD COLUMN forbidden integer",
                            "DROP TABLE unread_publication_outbox",
                            "TRUNCATE unread_publication_outbox",
                            "UPDATE flyway_schema_history SET success = false WHERE version = '2'",
                        )
                        .forEach { sql ->
                            assertFailsWith<SQLException>(sql) { statement.execute(sql) }
                        }
                }
            }
        }
    }

    @Test
    fun databaseConstraintsRejectInvalidScopeRevisionAndDuplicateNullableKeys() {
        UnreadPublicationDatabase().use { database ->
            database.start()
            val store = PostgresUnreadPublicationStore(database.namedJdbc)
            database.transaction { store.record(activityScope()) }
            listOf(
                    "scope_revision = 0",
                    "scope_revision = -1",
                    "published_revision = scope_revision + 1",
                    "change = 'unknown'",
                    "channel_id = NULL",
                    "recipient_user_id = '$USER'::uuid",
                    "membership_id = '$MEMBERSHIP'::uuid",
                    "attempt_count = -1",
                    "dead_lettered_revision = scope_revision + 1",
                    "dead_lettered_revision = scope_revision, dead_letter_checkpoint_seq = NULL",
                )
                .forEach { mutation ->
                    assertFailsWith<DataIntegrityViolationException>(mutation) {
                        database.transaction {
                            database.jdbc.update("UPDATE unread_publication_outbox SET $mutation")
                        }
                    }
                }
            assertFailsWith<DataIntegrityViolationException> {
                database.jdbc.update(
                    "INSERT INTO unread_publication_outbox(change, server_id, channel_id, scope_epoch, scope_revision, publication_id, occurred_at, published_revision, pending_since, attempt_count, next_attempt_at) VALUES ('channel_activity', ?, ?, ?, 1, ?, now(), 0, now(), 0, now())",
                    SERVER,
                    CHANNEL,
                    UUID.randomUUID(),
                    UUID.randomUUID(),
                )
            }
        }
    }

    private companion object {
        val TABLES =
            setOf(
                "channel_activity",
                "membership_read_scopes",
                "channel_reads",
                "recovery_email_jobs",
                "email_delivery_attempts",
                "channel_deletion_acks",
                "unread_publication_outbox",
                "server_deletions",
                "notification_mutes",
                "channel_mentions",
                "notification_preferences",
                "notification_history",
                "push_settings",
                "push_devices",
                "push_deliveries",
            )
        val REQUIRED_INDEXES =
            listOf("ix_unread_publication_pending", "ix_unread_publication_retention")
    }
}
