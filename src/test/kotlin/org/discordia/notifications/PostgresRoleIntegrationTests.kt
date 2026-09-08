package org.discordia.notifications

import java.sql.Connection
import java.sql.DriverManager
import java.sql.SQLException
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

@Testcontainers(disabledWithoutDocker = true)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class PostgresRoleIntegrationTests {

    @Container
    val postgres =
        PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
            .withDatabaseName("discordia_notifications_test")
            .withUsername("discordia_notifications_test_admin")
            .withPassword("admin-password")
            .withInitScript("postgres/init-roles.sql")

    @Test
    fun separatesMigrationAndRuntimePermissions() {
        Flyway.configure()
            .dataSource(
                postgres.jdbcUrl,
                "discordia_notifications_test_migration",
                "migration-password",
            )
            .placeholders(mapOf("runtime_role" to "discordia_notifications_test_app"))
            .load()
            .migrate()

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
                        assertEquals(6, result.getInt(1))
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
                        assertEquals(6, result.getInt(1))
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
        private const val TABLE_NAMES =
            "'channel_activity', 'membership_read_scopes', 'channel_reads', " +
                "'recovery_email_jobs', 'email_delivery_attempts', 'channel_deletion_acks'"
    }
}
