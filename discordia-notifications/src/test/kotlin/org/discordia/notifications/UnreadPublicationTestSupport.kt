package org.discordia.notifications

import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.test.assertTrue
import org.discordia.notifications.application.PushDeliveryRecorder
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.contract.DirectMessageCreatedPayload
import org.discordia.notifications.contract.PrivateCallRingEndedPayload
import org.discordia.notifications.contract.PrivateCallRingingPayload
import org.flywaydb.core.Flyway
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.jdbc.datasource.DataSourceTransactionManager
import org.springframework.jdbc.datasource.DriverManagerDataSource
import org.springframework.transaction.support.TransactionTemplate
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

/** Real PostgreSQL 17 fixture. Starting it fails when Docker is unavailable; cases never skip. */
internal class UnreadPublicationDatabase : AutoCloseable {
    val postgres =
        PostgreSQLContainer(DockerImageName.parse("postgres:17-bookworm"))
            .withDatabaseName("unread_publication_test")
            .withUsername("migration_owner")
            .withPassword("disposable-test-password")
    lateinit var dataSource: DriverManagerDataSource
        private set

    lateinit var jdbc: JdbcTemplate
        private set

    lateinit var namedJdbc: NamedParameterJdbcTemplate
        private set

    lateinit var transactions: TransactionTemplate
        private set

    fun start(target: String? = null) {
        postgres.start()
        dataSource = DriverManagerDataSource(postgres.jdbcUrl, postgres.username, postgres.password)
        jdbc = JdbcTemplate(dataSource)
        namedJdbc = NamedParameterJdbcTemplate(dataSource)
        transactions = TransactionTemplate(DataSourceTransactionManager(dataSource))
        jdbc.execute("REVOKE CREATE ON SCHEMA public FROM PUBLIC")
        jdbc.execute("REVOKE TEMPORARY ON DATABASE unread_publication_test FROM PUBLIC")
        jdbc.execute("CREATE ROLE unread_runtime LOGIN PASSWORD 'disposable-runtime-password'")
        migrate(target)
    }

    fun migrate(target: String? = null): Int {
        val configuration =
            Flyway.configure()
                .dataSource(dataSource)
                .locations("classpath:db/migration")
                .placeholders(mapOf("runtime_role" to "unread_runtime"))
        if (target != null) configuration.target(target)
        return configuration.load().migrate().migrationsExecuted
    }

    fun clear() {
        jdbc.execute(
            "TRUNCATE push_deliveries, push_devices, push_settings, notification_history, channel_mentions, unread_publication_outbox, channel_deletion_acks, channel_reads, " +
                "channel_activity, notification_mutes, notification_preferences, membership_read_scopes"
        )
    }

    fun <T> transaction(action: () -> T): T = transactions.execute { action() }!!

    fun pendingCount(): Long =
        jdbc.queryForObject(
            "SELECT count(*) FROM unread_publication_outbox " +
                "WHERE scope_revision > GREATEST(published_revision, COALESCE(dead_lettered_revision, 0))",
            Long::class.java,
        )!!

    fun dueNow() {
        jdbc.update(
            "UPDATE unread_publication_outbox SET next_attempt_at = clock_timestamp() " +
                "WHERE scope_revision > GREATEST(published_revision, COALESCE(dead_lettered_revision, 0))"
        )
    }

    fun seedActivity(channelId: UUID = CHANNEL, sequence: Long = 7) {
        jdbc.update(
            "INSERT INTO channel_activity(channel_id, server_id, latest_message_sequence, latest_message_at) " +
                "VALUES (?, ?, ?, ?)",
            channelId,
            SERVER,
            sequence,
            java.sql.Timestamp.from(TIME),
        )
    }

    fun seedMembership(membershipId: UUID = MEMBERSHIP, userId: UUID = USER) {
        jdbc.update(
            "INSERT INTO membership_read_scopes(membership_id, server_id, user_id, access_version, changed_at) " +
                "VALUES (?, ?, ?, 1, ?)",
            membershipId,
            SERVER,
            userId,
            java.sql.Timestamp.from(TIME),
        )
    }

    /** Seed the normative limit using set-based SQL rather than 100,000 application calls. */
    fun fillPending(count: Int = 100_000) {
        jdbc.update(
            """
            INSERT INTO unread_publication_outbox(
                change, server_id, channel_id, scope_epoch, scope_revision, publication_id,
                occurred_at, published_revision, pending_since, attempt_count, next_attempt_at)
            SELECT 'channel_activity', ?, md5('channel-' || n)::uuid, md5('epoch-' || n)::uuid,
                   1, md5('publication-' || n)::uuid, now(), 0, now(), 0, now()
            FROM generate_series(1, ?) AS n
            """
                .trimIndent(),
            SERVER,
            count,
        )
    }

    override fun close() {
        postgres.stop()
    }
}

internal val SERVER = UUID.fromString("10000000-0000-4000-8000-000000000001")
internal val CHANNEL = UUID.fromString("11000000-0000-4000-8000-000000000001")
internal val USER = UUID.fromString("12000000-0000-4000-8000-000000000001")
internal val MEMBERSHIP = UUID.fromString("13000000-0000-4000-8000-000000000001")
internal val TIME: Instant = Instant.parse("2026-10-01T12:00:00Z")

/** Mention intake without push work, for suites that do not exercise push delivery. */
internal val NO_PUSH =
    object : PushDeliveryRecorder {
        override fun recordMentions(
            serverId: UUID,
            channelId: UUID,
            messageId: UUID,
            sequence: Long,
            occurredAt: Instant,
            membershipIds: List<UUID>,
        ) = 0

        override fun recordDirectMessage(payload: DirectMessageCreatedPayload) = 0

        override fun recordCallRinging(payload: PrivateCallRingingPayload) = 0

        override fun recordCallRingEnded(payload: PrivateCallRingEndedPayload) = 0
    }

internal fun activityScope(channelId: UUID = CHANNEL): UnreadPublicationScope =
    UnreadPublicationScope("channel_activity", SERVER, channelId)

internal fun readScope(membershipId: UUID = MEMBERSHIP): UnreadPublicationScope =
    UnreadPublicationScope("channel_read", SERVER, CHANNEL, USER, membershipId)

internal fun awaitUnread(
    description: String,
    timeout: Duration = Duration.ofSeconds(8),
    condition: () -> Boolean,
) {
    val deadline = System.nanoTime() + timeout.toNanos()
    while (System.nanoTime() < deadline) {
        if (condition()) return
        Thread.sleep(20)
    }
    assertTrue(condition(), "Timed out waiting for $description")
}
