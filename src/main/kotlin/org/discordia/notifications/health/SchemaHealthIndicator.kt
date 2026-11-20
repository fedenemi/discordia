package org.discordia.notifications.health

import java.sql.Connection
import javax.sql.DataSource
import org.discordia.notifications.config.DatabaseProperties
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/**
 * Reports whether the database is reachable and contains the required migrated schema.
 *
 * @property dataSource runtime database connection source.
 * @property properties validated limits used to bound the readiness query.
 */
@Component("schema")
@Profile("!migration")
class SchemaHealthIndicator(
    private val dataSource: DataSource,
    private val properties: DatabaseProperties,
) : HealthIndicator {

    /** Returns `UP` only when V1-V9 and every required runtime table and index are present. */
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

/**
 * Checks Flyway V1-V9 history, every runtime table, and required cleanup/outbox/push indexes in one
 * bounded query so readiness stays down for partially migrated schemas.
 *
 * @param queryTimeoutSeconds positive JDBC query timeout in whole seconds.
 * @return whether the complete schema contract is present.
 */
private fun Connection.readinessQuery(queryTimeoutSeconds: Int): Boolean {
    prepareStatement(SCHEMA_READINESS_SQL).use { statement ->
        statement.queryTimeout = queryTimeoutSeconds
        statement.executeQuery().use { result ->
            result.next()
            return result.getBoolean(1) &&
                result.getBoolean(2) &&
                result.getBoolean(3) &&
                result.getBoolean(4) &&
                result.getBoolean(5) &&
                result.getBoolean(6) &&
                result.getBoolean(7) &&
                result.getBoolean(8)
        }
    }
}

private val SCHEMA_READINESS_SQL =
    """
    SELECT
        EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '4' AND success)
            AND EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '5' AND success)
            AND EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '6' AND success)
            AND EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '7' AND success)
            AND EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '8' AND success)
            AND EXISTS (SELECT 1 FROM flyway_schema_history WHERE version = '9' AND success)
            AND (SELECT count(*) = 6 FROM pg_indexes WHERE schemaname = 'public' AND indexname IN (
                'ix_push_devices_user', 'ix_push_devices_session', 'ix_push_deliveries_due',
                'ix_push_deliveries_user', 'ix_push_deliveries_membership', 'ix_push_deliveries_channel'))
            AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_notification_history_user')
            AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_notification_history_channel')
            AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_notification_history_expiry')
            AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_notification_preferences_channel')
            AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_notification_preferences_server')
            AND EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_channel_mentions_cleanup'),
        EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ix_notification_mutes_channel'),
        EXISTS (
            SELECT 1
            FROM flyway_schema_history
            WHERE version = '1' AND success
        ),
        EXISTS (
            SELECT 1
            FROM flyway_schema_history
            WHERE version = '2' AND success
        ),
        EXISTS (
            SELECT 1
            FROM flyway_schema_history
            WHERE version = '3' AND success
        ),
        (
            SELECT count(*) = 15
            FROM information_schema.tables
            WHERE table_schema = 'public'
              AND table_name IN (
                  'channel_activity',
                  'membership_read_scopes',
                  'channel_reads',
                  'recovery_email_jobs',
                  'email_delivery_attempts',
                  'channel_deletion_acks',
                  'unread_publication_outbox',
                  'server_deletions',
                  'notification_mutes',
                  'channel_mentions',
                  'notification_preferences',
                  'notification_history',
                  'push_settings',
                  'push_devices',
                  'push_deliveries'
              )
        ),
        (
            SELECT count(*) = 2
            FROM pg_indexes
            WHERE schemaname = 'public'
              AND tablename = 'unread_publication_outbox'
              AND indexname IN (
                  'ix_unread_publication_pending',
                  'ix_unread_publication_retention'
              )
        ),
        (
            SELECT count(*) = 2
            FROM pg_indexes
            WHERE schemaname = 'public'
              AND tablename = 'server_deletions'
              AND indexname IN (
                  'ix_server_deletions_cleanup',
                  'ix_server_deletions_publication'
              )
        )
    """
        .trimIndent()

/** Rounds a duration up to a positive whole-second JDBC query timeout. */
private fun java.time.Duration.toQueryTimeoutSeconds(): Int =
    toMillis().coerceAtLeast(1).let { millis -> ((millis + 999) / 1000).coerceAtLeast(1).toInt() }
