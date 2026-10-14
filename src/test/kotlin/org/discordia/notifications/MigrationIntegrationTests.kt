package org.discordia.notifications

import java.sql.Connection
import java.sql.DriverManager
import java.sql.SQLException
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.Test
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

@Testcontainers
class MigrationIntegrationTests {

    @Test
    fun migratesSchemaAndEnforcesItsOperationalContract() {
        prepareDatabase()
        migrate()

        adminConnection().use { connection ->
            assertSchemaMetadata(connection)
            assertOperationalConstraints(connection)
            assertCascadeBehavior(connection)
        }

        runtimeConnection().use { connection -> assertRuntimePermissions(connection) }
    }

    private fun prepareDatabase() {
        adminConnection().use { connection ->
            connection.createStatement().use { statement ->
                statement.execute(
                    "REVOKE TEMPORARY ON DATABASE \"${postgres.databaseName}\" FROM PUBLIC"
                )
                statement.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
                statement.execute(
                    "CREATE ROLE \"$RUNTIME_ROLE\" LOGIN PASSWORD '$RUNTIME_PASSWORD'"
                )
            }
        }
    }

    private fun migrate() {
        Flyway.configure()
            .dataSource(postgres.jdbcUrl, postgres.username, postgres.password)
            .locations("classpath:db/migration")
            .placeholders(mapOf("runtime_role" to RUNTIME_ROLE))
            .load()
            .migrate()
    }

    private fun assertSchemaMetadata(connection: Connection) {
        connection.createStatement().use { statement ->
            statement
                .executeQuery(
                    """
                    SELECT count(*)
                    FROM information_schema.tables
                    WHERE table_schema = 'public'
                      AND table_name IN ($TABLE_NAMES)
                    """
                        .trimIndent()
                )
                .use { result ->
                    assertTrue(result.next())
                    assertEquals(8, result.getInt(1))
                }

            val constraints = mutableSetOf<String>()
            statement
                .executeQuery(
                    """
                    SELECT c.conname
                    FROM pg_constraint c
                    JOIN pg_class r ON r.oid = c.conrelid
                    JOIN pg_namespace n ON n.oid = r.relnamespace
                    WHERE n.nspname = 'public'
                      AND r.relname IN ($V1_TABLE_NAMES)
                      AND c.contype IN ('c', 'f', 'p', 'u')
                    """
                        .trimIndent()
                )
                .use { result -> while (result.next()) constraints += result.getString(1) }
            assertEquals(EXPECTED_CONSTRAINTS, constraints)

            val indexes = mutableSetOf<String>()
            statement
                .executeQuery(
                    """
                    SELECT indexname
                    FROM pg_indexes
                    WHERE schemaname = 'public'
                      AND indexname IN ($INDEX_NAMES)
                    """
                        .trimIndent()
                )
                .use { result -> while (result.next()) indexes += result.getString(1) }
            assertEquals(EXPECTED_INDEXES, indexes)

            statement
                .executeQuery(
                    "SELECT pg_get_indexdef(indexrelid) FROM pg_stat_all_indexes " +
                        "WHERE schemaname = 'public' " +
                        "AND indexrelname = 'ix_channel_reads_channel_cleanup'"
                )
                .use { result ->
                    assertTrue(result.next())
                    assertTrue(result.getString(1).contains("(channel_id, membership_id)"))
                }
        }
    }

    private fun assertOperationalConstraints(connection: Connection) {
        connection.createStatement().use { statement ->
            statement.execute(
                "INSERT INTO channel_activity(channel_id, server_id) VALUES " +
                    "('$CHANNEL_ID', '$SERVER_ID'), ('$OTHER_CHANNEL_ID', '$OTHER_SERVER_ID')"
            )
            statement.execute(
                "INSERT INTO membership_read_scopes(membership_id, server_id, user_id, access_version, changed_at) VALUES " +
                    "('$MEMBERSHIP_ID', '$SERVER_ID', '$USER_ID', 1, now()), " +
                    "('$OTHER_MEMBERSHIP_ID', '$OTHER_SERVER_ID', '$OTHER_USER_ID', 1, now())"
            )
            statement.execute(
                "INSERT INTO channel_reads(membership_id, channel_id, server_id, read_sequence, read_at) " +
                    "VALUES ('$MEMBERSHIP_ID', '$CHANNEL_ID', '$SERVER_ID', 0, now())"
            )
            statement.execute(
                "INSERT INTO channel_deletion_acks(event_id, channel_id, server_id, received_at, updated_at) " +
                    "VALUES ('$ACK_ID', '$CHANNEL_ID', '$SERVER_ID', now(), now())"
            )
            statement.execute(validRecoveryJobSql(JOB_ID, RESET_ID))
            statement.execute(
                "INSERT INTO email_delivery_attempts(attempt_id, job_id, attempt_number, status, started_at) " +
                    "VALUES ('$ATTEMPT_ID', '$JOB_ID', 1, 'started', now())"
            )
        }

        assertSqlFails(
            "INSERT INTO channel_activity(channel_id, server_id, latest_message_sequence) " +
                "VALUES ('$BAD_SEQUENCE_CHANNEL_ID', '$SERVER_ID', -1)"
        )
        assertSqlFails(
            "INSERT INTO channel_activity(channel_id, server_id, is_deleted) " +
                "VALUES ('$BAD_DELETION_CHANNEL_ID', '$SERVER_ID', true)"
        )
        assertSqlFails(
            "INSERT INTO membership_read_scopes(membership_id, server_id, user_id, access_version, changed_at) " +
                "VALUES ('$BAD_VERSION_MEMBERSHIP_ID', '$SERVER_ID', '$USER_ID', 0, now())"
        )
        assertSqlFails(
            "INSERT INTO membership_read_scopes(membership_id, server_id, user_id, access_version, is_active, changed_at, removed_at) " +
                "VALUES ('$ACTIVE_REMOVED_MEMBERSHIP_ID', '$SERVER_ID', '$USER_ID', 1, true, now(), now())"
        )
        assertSqlFails(
            "INSERT INTO membership_read_scopes(membership_id, server_id, user_id, access_version, is_active, changed_at) " +
                "VALUES ('$INACTIVE_UNREMOVED_MEMBERSHIP_ID', '$SERVER_ID', '$USER_ID', 1, false, now())"
        )
        assertSqlFails(
            "UPDATE channel_reads SET read_sequence = -1 " +
                "WHERE membership_id = '$MEMBERSHIP_ID' AND channel_id = '$CHANNEL_ID'"
        )
        assertSqlFails(
            "INSERT INTO channel_reads(membership_id, channel_id, server_id, read_at) " +
                "VALUES ('$OTHER_MEMBERSHIP_ID', '$CHANNEL_ID', '$SERVER_ID', now())"
        )
        assertSqlFails(
            "INSERT INTO channel_reads(membership_id, channel_id, server_id, read_at) " +
                "VALUES ('$MEMBERSHIP_ID', '$OTHER_CHANNEL_ID', '$SERVER_ID', now())"
        )
        assertSqlFails("DELETE FROM membership_read_scopes WHERE membership_id = '$MEMBERSHIP_ID'")
        assertSqlFails("DELETE FROM channel_activity WHERE channel_id = '$CHANNEL_ID'")

        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 101),
                idWithSequence(RESET_ID, 101),
                fingerprintBytes = 31,
            )
        )
        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 103),
                idWithSequence(RESET_ID, 103),
                status = "invalid",
            )
        )
        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 105),
                idWithSequence(RESET_ID, 105),
                attemptCount = 6,
            )
        )
        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 107),
                idWithSequence(RESET_ID, 107),
                protectedPayload = "decode('00', 'hex')",
            )
        )
        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 109),
                idWithSequence(RESET_ID, 109),
                encryptionKeyId = "'key-1'",
            )
        )
        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 111),
                idWithSequence(RESET_ID, 111),
                leaseId = "'$LEASE_ID'",
            )
        )
        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 113),
                idWithSequence(RESET_ID, 113),
                status = "sending",
            )
        )
        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 115),
                idWithSequence(RESET_ID, 115),
                leaseId = "'$LEASE_ID'",
                leaseExpiresAt = "now()",
            )
        )
        assertSqlFails(
            recoveryJobSql(
                idWithSequence(JOB_ID, 117),
                idWithSequence(RESET_ID, 117),
                status = "sent",
                protectedPayload = "decode('00', 'hex')",
                encryptionKeyId = "'key-1'",
            )
        )

        assertSqlFails(
            "INSERT INTO email_delivery_attempts(attempt_id, job_id, attempt_number, status, started_at) " +
                "VALUES ('$BAD_ATTEMPT_ID', '$JOB_ID', 0, 'started', now())"
        )
        assertSqlFails(
            "INSERT INTO email_delivery_attempts(attempt_id, job_id, attempt_number, status, started_at) " +
                "VALUES ('$BAD_STATUS_ATTEMPT_ID', '$JOB_ID', 2, 'invalid', now())"
        )
        assertSqlFails(
            "INSERT INTO email_delivery_attempts(attempt_id, job_id, attempt_number, status, started_at, completed_at) " +
                "VALUES ('$BAD_COMPLETION_ATTEMPT_ID', '$JOB_ID', 2, 'started', now(), now())"
        )
        assertSqlFails(
            "INSERT INTO email_delivery_attempts(attempt_id, job_id, attempt_number, status, started_at) " +
                "VALUES ('$BAD_JOB_ATTEMPT_ID', '$UNKNOWN_JOB_ID', 2, 'started', now())"
        )

        assertSqlFails(
            "INSERT INTO channel_deletion_acks(event_id, channel_id, server_id, publication_status, received_at, updated_at) " +
                "VALUES ('$BAD_ACK_STATUS_ID', '$OTHER_CHANNEL_ID', '$OTHER_SERVER_ID', 'invalid', now(), now())"
        )
        assertSqlFails(
            "INSERT INTO channel_deletion_acks(event_id, channel_id, server_id, publication_status, received_at, updated_at) " +
                "VALUES ('$BAD_ACK_TIME_ID', '$OTHER_CHANNEL_ID', '$OTHER_SERVER_ID', 'published', now(), now())"
        )
        assertSqlFails(
            "INSERT INTO channel_deletion_acks(event_id, channel_id, server_id, publication_status, received_at, published_at, updated_at) " +
                "VALUES ('$BAD_ACK_PENDING_TIME_ID', '$OTHER_CHANNEL_ID', '$OTHER_SERVER_ID', 'pending', now(), now(), now())"
        )
        assertSqlFails(
            "INSERT INTO channel_deletion_acks(event_id, channel_id, server_id, received_at, updated_at) " +
                "VALUES ('$BAD_ACK_FK_ID', '$UNKNOWN_CHANNEL_ID', '$SERVER_ID', now(), now())"
        )
    }

    private fun assertCascadeBehavior(connection: Connection) {
        connection.createStatement().use { statement ->
            statement.execute(validRecoveryJobSql(CASCADE_JOB_ID, CASCADE_RESET_ID))
            statement.execute(
                "INSERT INTO email_delivery_attempts(attempt_id, job_id, attempt_number, status, started_at) " +
                    "VALUES ('$CASCADE_ATTEMPT_ID', '$CASCADE_JOB_ID', 1, 'started', now())"
            )
            statement.execute(
                "DELETE FROM recovery_email_jobs WHERE source_event_id = '$CASCADE_JOB_ID'"
            )
            statement
                .executeQuery(
                    "SELECT count(*) FROM email_delivery_attempts WHERE attempt_id = '$CASCADE_ATTEMPT_ID'"
                )
                .use { result ->
                    assertTrue(result.next())
                    assertEquals(0, result.getInt(1))
                }
        }
    }

    private fun assertRuntimePermissions(connection: Connection) {
        connection.createStatement().use { statement ->
            assertFalse(
                queryBoolean(
                    connection,
                    "SELECT has_schema_privilege(current_user, 'public', 'CREATE')",
                )
            )
            assertTrue(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.channel_activity', 'SELECT')",
                )
            )
            assertTrue(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.channel_activity', 'INSERT')",
                )
            )
            assertTrue(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.channel_activity', 'UPDATE')",
                )
            )
            assertTrue(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.channel_activity', 'DELETE')",
                )
            )
            assertTrue(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.flyway_schema_history', 'SELECT')",
                )
            )
            assertFalse(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.flyway_schema_history', 'INSERT')",
                )
            )
            assertFalse(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.flyway_schema_history', 'UPDATE')",
                )
            )
            assertFalse(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.flyway_schema_history', 'DELETE')",
                )
            )
            assertFalse(
                queryBoolean(
                    connection,
                    "SELECT has_table_privilege(current_user, 'public.flyway_schema_history', 'TRUNCATE')",
                )
            )

            statement.execute(
                "INSERT INTO channel_activity(channel_id, server_id) VALUES " +
                    "('$RUNTIME_CHANNEL_ID', '$SERVER_ID')"
            )
            statement.execute(
                "UPDATE channel_activity SET latest_message_sequence = 1 " +
                    "WHERE channel_id = '$RUNTIME_CHANNEL_ID'"
            )
            statement.execute(
                "DELETE FROM channel_activity WHERE channel_id = '$RUNTIME_CHANNEL_ID'"
            )
            assertSqlFailsAsRuntime(connection, "CREATE TABLE runtime_denial(id integer)")
            assertSqlFailsAsRuntime(connection, "CREATE TEMP TABLE runtime_temp_denial(id integer)")
            assertSqlFailsAsRuntime(
                connection,
                "INSERT INTO flyway_schema_history SELECT * FROM flyway_schema_history WHERE false",
            )
            assertSqlFailsAsRuntime(
                connection,
                "UPDATE flyway_schema_history SET success = success WHERE false",
            )
            assertSqlFailsAsRuntime(connection, "DELETE FROM flyway_schema_history WHERE false")
            assertSqlFailsAsRuntime(connection, "TRUNCATE TABLE flyway_schema_history")
        }
    }

    private fun recoveryJobSql(
        sourceEventId: String,
        resetId: String,
        fingerprintBytes: Int = 32,
        status: String = "pending",
        attemptCount: Int = 0,
        protectedPayload: String = "NULL",
        encryptionKeyId: String = "NULL",
        leaseId: String = "NULL",
        leaseExpiresAt: String = "NULL",
    ): String =
        "INSERT INTO recovery_email_jobs(" +
            "source_event_id, reset_id, user_id, envelope_fingerprint, protected_payload, " +
            "encryption_key_id, expires_at, status, attempt_count, next_attempt_at, lease_id, " +
            "lease_expires_at, created_at, updated_at) VALUES (" +
            "'$sourceEventId', '$resetId', '$USER_ID', decode(repeat('00', $fingerprintBytes), 'hex'), " +
            "$protectedPayload, $encryptionKeyId, now(), '$status', $attemptCount, now(), " +
            "$leaseId, $leaseExpiresAt, now(), now())"

    private fun validRecoveryJobSql(sourceEventId: String, resetId: String): String =
        recoveryJobSql(sourceEventId, resetId)

    private fun assertSqlFails(sql: String) {
        adminConnection().use { connection ->
            connection.autoCommit = false
            try {
                connection.createStatement().use { statement -> statement.execute(sql) }
                throw AssertionError("Expected SQL to fail: $sql")
            } catch (_: SQLException) {
                // The statement is expected to violate a named migration constraint.
            } finally {
                connection.rollback()
            }
        }
    }

    private fun assertSqlFailsAsRuntime(connection: Connection, sql: String) {
        try {
            connection.createStatement().use { statement -> statement.execute(sql) }
            throw AssertionError("Expected runtime SQL to fail: $sql")
        } catch (_: SQLException) {
            // The runtime role is expected to lack this privilege.
        }
    }

    private fun adminConnection(): Connection =
        DriverManager.getConnection(postgres.jdbcUrl, postgres.username, postgres.password)

    private fun runtimeConnection(): Connection =
        DriverManager.getConnection(postgres.jdbcUrl, RUNTIME_ROLE, RUNTIME_PASSWORD)

    private fun queryBoolean(connection: Connection, sql: String): Boolean =
        connection.createStatement().use { statement ->
            statement.executeQuery(sql).use { result ->
                check(result.next())
                result.getBoolean(1)
            }
        }

    private fun idWithSequence(base: String, sequence: Int): String =
        base.dropLast(4) + sequence.toString().padStart(4, 48.toChar())

    companion object {
        private const val RUNTIME_ROLE = "notifications_runtime"
        private const val RUNTIME_PASSWORD = "runtime-password"

        private const val SERVER_ID = "00000000-0000-0000-0000-000000000001"
        private const val CHANNEL_ID = "00000000-0000-0000-0000-000000000002"
        private const val MEMBERSHIP_ID = "00000000-0000-0000-0000-000000000003"
        private const val USER_ID = "00000000-0000-0000-0000-000000000004"
        private const val OTHER_SERVER_ID = "00000000-0000-0000-0000-000000000011"
        private const val OTHER_CHANNEL_ID = "00000000-0000-0000-0000-000000000012"
        private const val OTHER_MEMBERSHIP_ID = "00000000-0000-0000-0000-000000000013"
        private const val OTHER_USER_ID = "00000000-0000-0000-0000-000000000014"
        private const val ACK_ID = "00000000-0000-0000-0000-000000000021"
        private const val JOB_ID = "00000000-0000-0000-0000-000000000031"
        private const val RESET_ID = "00000000-0000-0000-0000-000000000032"
        private const val ATTEMPT_ID = "00000000-0000-0000-0000-000000000033"
        private const val LEASE_ID = "00000000-0000-0000-0000-000000000034"
        private const val CASCADE_JOB_ID = "00000000-0000-0000-0000-000000000041"
        private const val CASCADE_RESET_ID = "00000000-0000-0000-0000-000000000042"
        private const val CASCADE_ATTEMPT_ID = "00000000-0000-0000-0000-000000000043"
        private const val RUNTIME_CHANNEL_ID = "00000000-0000-0000-0000-000000000051"
        private const val UNKNOWN_JOB_ID = "00000000-0000-0000-0000-000000000061"
        private const val UNKNOWN_CHANNEL_ID = "00000000-0000-0000-0000-000000000062"
        private const val BAD_SEQUENCE_CHANNEL_ID = "00000000-0000-0000-0000-000000000071"
        private const val BAD_DELETION_CHANNEL_ID = "00000000-0000-0000-0000-000000000072"
        private const val BAD_VERSION_MEMBERSHIP_ID = "00000000-0000-0000-0000-000000000073"
        private const val ACTIVE_REMOVED_MEMBERSHIP_ID = "00000000-0000-0000-0000-000000000074"
        private const val INACTIVE_UNREMOVED_MEMBERSHIP_ID = "00000000-0000-0000-0000-000000000075"
        private const val BAD_ATTEMPT_ID = "00000000-0000-0000-0000-000000000081"
        private const val BAD_STATUS_ATTEMPT_ID = "00000000-0000-0000-0000-000000000082"
        private const val BAD_COMPLETION_ATTEMPT_ID = "00000000-0000-0000-0000-000000000083"
        private const val BAD_JOB_ATTEMPT_ID = "00000000-0000-0000-0000-000000000084"
        private const val BAD_ACK_STATUS_ID = "00000000-0000-0000-0000-000000000091"
        private const val BAD_ACK_TIME_ID = "00000000-0000-0000-0000-000000000092"
        private const val BAD_ACK_PENDING_TIME_ID = "00000000-0000-0000-0000-000000000093"
        private const val BAD_ACK_FK_ID = "00000000-0000-0000-0000-000000000094"

        private const val V1_TABLE_NAMES =
            "'channel_activity', 'membership_read_scopes', 'channel_reads', " +
                "'recovery_email_jobs', 'email_delivery_attempts', 'channel_deletion_acks'"

        private const val TABLE_NAMES =
            V1_TABLE_NAMES + ", 'unread_publication_outbox', 'server_deletions'"

        private const val INDEX_NAMES =
            "'ix_channel_activity_cleanup', 'ix_membership_read_scopes_active_user', " +
                "'ix_membership_read_scopes_removed_cleanup', 'ix_channel_reads_channel_cleanup', " +
                "'ix_recovery_email_jobs_due', 'ix_recovery_email_jobs_abandoned_leases', " +
                "'ix_recovery_email_jobs_expiry', 'ix_recovery_email_jobs_retention', " +
                "'ix_channel_deletion_acks_publication', " +
                "'ix_unread_publication_pending', 'ix_unread_publication_retention', " +
                "'ix_server_deletions_cleanup', 'ix_server_deletions_publication'"

        private val EXPECTED_CONSTRAINTS =
            setOf(
                "pk_channel_activity",
                "uq_channel_activity_channel_server",
                "ck_channel_activity_sequence_nonnegative",
                "ck_channel_activity_deletion_state",
                "pk_membership_read_scopes",
                "uq_membership_read_scopes_membership_server",
                "ck_membership_read_scopes_access_version_positive",
                "ck_membership_read_scopes_lifecycle",
                "pk_channel_reads",
                "ck_channel_reads_sequence_nonnegative",
                "fk_channel_reads_membership_server",
                "fk_channel_reads_activity_server",
                "pk_recovery_email_jobs",
                "uq_recovery_email_jobs_reset",
                "ck_recovery_email_jobs_fingerprint_length",
                "ck_recovery_email_jobs_status",
                "ck_recovery_email_jobs_attempt_count",
                "ck_recovery_email_jobs_payload_key_pair",
                "ck_recovery_email_jobs_lease_pair",
                "ck_recovery_email_jobs_lease_state",
                "ck_recovery_email_jobs_terminal_payload_erased",
                "pk_email_delivery_attempts",
                "uq_email_delivery_attempts_job_attempt",
                "ck_email_delivery_attempts_number",
                "ck_email_delivery_attempts_status",
                "ck_email_delivery_attempts_completion",
                "fk_email_delivery_attempts_job",
                "pk_channel_deletion_acks",
                "uq_channel_deletion_acks_channel_server",
                "ck_channel_deletion_acks_status",
                "ck_channel_deletion_acks_publication_time",
                "fk_channel_deletion_acks_activity_server",
            )

        private val EXPECTED_INDEXES =
            setOf(
                "ix_channel_activity_cleanup",
                "ix_membership_read_scopes_active_user",
                "ix_membership_read_scopes_removed_cleanup",
                "ix_channel_reads_channel_cleanup",
                "ix_recovery_email_jobs_due",
                "ix_recovery_email_jobs_abandoned_leases",
                "ix_recovery_email_jobs_expiry",
                "ix_recovery_email_jobs_retention",
                "ix_channel_deletion_acks_publication",
                "ix_unread_publication_pending",
                "ix_unread_publication_retention",
                "ix_server_deletions_cleanup",
                "ix_server_deletions_publication",
            )

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:17-bookworm"))
                .withDatabaseName("discordia_notifications_migration_test")
                .withUsername("notifications_migration")
                .withPassword("migration-password")
    }
}
