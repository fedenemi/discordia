package org.discordia.notifications

import java.sql.Connection
import java.sql.DriverManager
import java.sql.SQLException
import java.time.Clock
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelReadAdvanceOutcome
import org.discordia.notifications.persistence.PostgresChannelReadStore
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.jdbc.datasource.DriverManagerDataSource
import org.springframework.jdbc.support.JdbcTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

@Testcontainers
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class PostgresRoleIntegrationTests {

    @Container
    val postgres =
        PostgreSQLContainer(DockerImageName.parse("postgres:17-bookworm"))
            .withDatabaseName("discordia_notifications_test")
            .withUsername("discordia_notifications_test_admin")
            .withPassword("admin-password")
            .withInitScript("postgres/init-roles.sql")

    @BeforeEach
    fun migrate() {
        Flyway.configure()
            .dataSource(
                postgres.jdbcUrl,
                "discordia_notifications_test_migration",
                "migration-password",
            )
            .placeholders(mapOf("runtime_role" to "discordia_notifications_test_app"))
            .load()
            .migrate()
    }

    @Test
    fun separatesMigrationAndRuntimePermissions() {
        runtimeConnection().use { connection ->
            connection.createStatement().use { statement ->
                statement
                    .executeQuery(
                        "SELECT current_user, rolsuper FROM pg_roles WHERE rolname = current_user"
                    )
                    .use { result ->
                        assertTrue(result.next())
                        assertEquals("discordia_notifications_test_app", result.getString(1))
                        assertFalse(result.getBoolean(2))
                    }

                assertFalse(
                    queryBoolean(
                        connection,
                        "SELECT has_schema_privilege(current_user, 'public', 'CREATE')",
                    )
                )
                RUNTIME_TABLES.forEach { table ->
                    listOf("SELECT", "INSERT", "UPDATE", "DELETE").forEach { privilege ->
                        assertTrue(
                            queryBoolean(
                                connection,
                                "SELECT has_table_privilege(current_user, " +
                                    "'public.$table', '$privilege')",
                            ),
                            "$table must grant $privilege",
                        )
                    }
                    listOf("TRUNCATE", "REFERENCES", "TRIGGER").forEach { privilege ->
                        assertFalse(
                            queryBoolean(
                                connection,
                                "SELECT has_table_privilege(current_user, " +
                                    "'public.$table', '$privilege')",
                            ),
                            "$table must not grant $privilege",
                        )
                    }
                }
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
                    "INSERT INTO public.channel_activity(channel_id, server_id) VALUES " +
                        "('00000000-0000-0000-0000-000000000001', " +
                        "'00000000-0000-0000-0000-000000000002')"
                )
                statement.execute(
                    "UPDATE public.channel_activity SET latest_message_sequence = 1 " +
                        "WHERE channel_id = '00000000-0000-0000-0000-000000000001'"
                )
                statement.execute(
                    "DELETE FROM public.channel_activity " +
                        "WHERE channel_id = '00000000-0000-0000-0000-000000000001'"
                )

                assertFailsWith<SQLException> {
                    statement.execute("CREATE TABLE runtime_must_not_create_tables (id bigint)")
                }
                assertFailsWith<SQLException> {
                    statement.execute("CREATE TEMP TABLE runtime_temp_denial (id integer)")
                }
                assertFailsWith<SQLException> {
                    statement.execute(
                        "INSERT INTO public.flyway_schema_history " +
                            "SELECT * FROM public.flyway_schema_history WHERE false"
                    )
                }
                assertFailsWith<SQLException> {
                    statement.execute(
                        "UPDATE public.flyway_schema_history SET success = success WHERE false"
                    )
                }
                assertFailsWith<SQLException> {
                    statement.execute("DELETE FROM public.flyway_schema_history WHERE false")
                }
                assertFailsWith<SQLException> {
                    statement.execute("TRUNCATE TABLE public.flyway_schema_history")
                }
            }
        }

        adminConnection().use { connection ->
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
                statement
                    .executeQuery(
                        """
                        SELECT count(*)
                        FROM pg_tables
                        WHERE schemaname = 'public'
                          AND tablename IN ($TABLE_NAMES)
                          AND tableowner = 'discordia_notifications_test_migration'
                        """
                            .trimIndent()
                    )
                    .use { result ->
                        assertTrue(result.next())
                        assertEquals(8, result.getInt(1))
                    }
                statement
                    .executeQuery(
                        "SELECT tableowner FROM pg_tables " +
                            "WHERE schemaname = 'public' AND tablename = 'flyway_schema_history'"
                    )
                    .use { result ->
                        assertTrue(result.next())
                        assertEquals("discordia_notifications_test_migration", result.getString(1))
                    }
            }
        }
    }

    @Test
    fun runtimeRoleCanCreateAndAdvanceAChannelReadThroughTheRealStore() {
        adminConnection().use { connection ->
            connection.createStatement().use { statement ->
                statement.execute(
                    "DELETE FROM channel_reads WHERE membership_id = '$MEMBERSHIP_ID'"
                )
                statement.execute("DELETE FROM channel_activity WHERE channel_id = '$CHANNEL_ID'")
                statement.execute(
                    "DELETE FROM membership_read_scopes WHERE membership_id = '$MEMBERSHIP_ID'"
                )
                statement.execute(
                    "INSERT INTO membership_read_scopes(" +
                        "membership_id, server_id, user_id, access_version, changed_at" +
                        ") VALUES ('$MEMBERSHIP_ID', '$SERVER_ID', '$USER_ID', 7, " +
                        "TIMESTAMPTZ '2025-01-02T03:00:00Z')"
                )
                statement.execute(
                    "INSERT INTO channel_activity(" +
                        "channel_id, server_id, latest_message_sequence, latest_message_at" +
                        ") VALUES ('$CHANNEL_ID', '$SERVER_ID', 43, " +
                        "TIMESTAMPTZ '2025-01-02T03:04:00Z')"
                )
            }
        }

        val runtimeDataSource =
            DriverManagerDataSource(
                postgres.jdbcUrl,
                "discordia_notifications_test_app",
                "runtime-password",
            )
        val store =
            PostgresChannelReadStore(
                NamedParameterJdbcTemplate(runtimeDataSource),
                Clock.fixed(READ_AT, ZoneOffset.UTC),
            )
        val transactions = TransactionTemplate(JdbcTransactionManager(runtimeDataSource))

        val inserted = transactions.execute {
            store.advance(USER_ID, SERVER_ID, MEMBERSHIP_ID, CHANNEL_ID, 42)
        }
        val advanced = transactions.execute {
            store.advance(USER_ID, SERVER_ID, MEMBERSHIP_ID, CHANNEL_ID, 43)
        }

        assertEquals(ChannelReadAdvanceOutcome.ADVANCED, inserted.outcome)
        assertEquals(ChannelReadAdvanceOutcome.ADVANCED, advanced.outcome)
        adminConnection().use { connection ->
            connection
                .prepareStatement(
                    "SELECT membership_id, server_id, read_sequence, read_at " +
                        "FROM channel_reads WHERE membership_id = ? AND channel_id = ?"
                )
                .use { statement ->
                    statement.setObject(1, MEMBERSHIP_ID)
                    statement.setObject(2, CHANNEL_ID)
                    statement.executeQuery().use { result ->
                        assertTrue(result.next())
                        assertEquals(
                            MEMBERSHIP_ID,
                            result.getObject("membership_id", UUID::class.java),
                        )
                        assertEquals(SERVER_ID, result.getObject("server_id", UUID::class.java))
                        assertEquals(43, result.getLong("read_sequence"))
                        assertEquals(
                            READ_AT,
                            result
                                .getObject("read_at", java.time.OffsetDateTime::class.java)
                                .toInstant(),
                        )
                        assertFalse(result.next())
                    }
                }
        }
    }

    private fun adminConnection(): Connection =
        DriverManager.getConnection(postgres.jdbcUrl, postgres.username, postgres.password)

    private fun runtimeConnection(): Connection =
        DriverManager.getConnection(
            postgres.jdbcUrl,
            "discordia_notifications_test_app",
            "runtime-password",
        )

    private fun queryBoolean(connection: Connection, sql: String): Boolean =
        connection.createStatement().use { statement ->
            statement.executeQuery(sql).use { result ->
                check(result.next())
                result.getBoolean(1)
            }
        }

    companion object {
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000101")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000102")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000103")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000104")
        private val READ_AT = Instant.parse("2025-01-02T03:05:00Z")
        private val RUNTIME_TABLES =
            listOf(
                "channel_activity",
                "membership_read_scopes",
                "channel_reads",
                "recovery_email_jobs",
                "email_delivery_attempts",
                "channel_deletion_acks",
                "unread_publication_outbox",
                "server_deletions",
            )

        private const val TABLE_NAMES =
            "'channel_activity', 'membership_read_scopes', 'channel_reads', " +
                "'recovery_email_jobs', 'email_delivery_attempts', 'channel_deletion_acks', " +
                "'unread_publication_outbox', 'server_deletions'"
    }
}
