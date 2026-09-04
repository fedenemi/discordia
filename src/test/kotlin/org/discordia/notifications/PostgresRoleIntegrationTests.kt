package org.discordia.notifications

import java.sql.DriverManager
import java.sql.SQLException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import org.flywaydb.core.Flyway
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
            .load()
            .migrate()

        DriverManager.getConnection(
                postgres.jdbcUrl,
                "discordia_notifications_test_app",
                "runtime-password",
            )
            .use { connection ->
                connection.createStatement().use { statement ->
                    statement
                        .executeQuery(
                            "SELECT current_user, rolsuper FROM pg_roles WHERE rolname = current_user"
                        )
                        .use { result ->
                            result.next()
                            assertEquals("discordia_notifications_test_app", result.getString(1))
                            assertFalse(result.getBoolean(2))
                        }

                    assertFailsWith<SQLException> {
                        statement.execute("CREATE TABLE runtime_must_not_create_tables (id bigint)")
                    }
                }
            }

        DriverManager.getConnection(
                postgres.jdbcUrl,
                "discordia_notifications_test_admin",
                "admin-password",
            )
            .use { connection ->
                connection.createStatement().use { statement ->
                    statement
                        .executeQuery(
                            "SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'flyway_schema_history'"
                        )
                        .use { result ->
                            result.next()
                            assertEquals(
                                "discordia_notifications_test_migration",
                                result.getString(1),
                            )
                        }
                    statement
                        .executeQuery(
                            "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'flyway_schema_history'"
                        )
                        .use { result ->
                            result.next()
                            assertEquals(0, result.getInt(1))
                        }
                }
            }
    }
}
