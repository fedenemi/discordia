package org.discordia.notifications.health

import java.sql.Connection
import javax.sql.DataSource
import org.discordia.notifications.config.DatabaseProperties
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

@Component("schema")
@Profile("!migration")
class SchemaHealthIndicator(
    private val dataSource: DataSource,
    private val properties: DatabaseProperties,
) : HealthIndicator {

    override fun health(): Health =
        runCatching {
                dataSource.connection.use { connection ->
                    connection.readinessQuery(properties.connectTimeout.toQueryTimeoutSeconds())
                }
            }
            .fold(
                onSuccess = { if (it) Health.up().build() else Health.down().build() },
                onFailure = { Health.down().build() },
            )
}

private fun Connection.readinessQuery(queryTimeoutSeconds: Int): Boolean {
    prepareStatement(
            """
            SELECT
                EXISTS (
                    SELECT 1
                    FROM flyway_schema_history
                    WHERE version = '1' AND success
                ),
                (
                    SELECT count(*) = 6
                    FROM information_schema.tables
                    WHERE table_schema = 'public'
                      AND table_name IN (
                          'channel_activity',
                          'membership_read_scopes',
                          'channel_reads',
                          'recovery_email_jobs',
                          'email_delivery_attempts',
                          'channel_deletion_acks'
                      )
                )
            """
                .trimIndent()
        )
        .use { statement ->
            statement.queryTimeout = queryTimeoutSeconds
            statement.executeQuery().use { result ->
                result.next()
                return result.getBoolean(1) && result.getBoolean(2)
            }
        }
}

private fun java.time.Duration.toQueryTimeoutSeconds(): Int =
    toMillis().coerceAtLeast(1).let { millis -> ((millis + 999) / 1000).coerceAtLeast(1).toInt() }
