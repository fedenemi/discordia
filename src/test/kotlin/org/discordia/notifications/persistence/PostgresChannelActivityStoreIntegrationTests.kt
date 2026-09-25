package org.discordia.notifications.persistence

import java.sql.DriverManager
import java.sql.Types
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelActivityUpdateOutcome
import org.discordia.notifications.application.ChannelServerConflictException
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.jdbc.datasource.DataSourceTransactionManager
import org.springframework.jdbc.datasource.DriverManagerDataSource
import org.springframework.transaction.support.TransactionTemplate
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

@Testcontainers(disabledWithoutDocker = true)
class PostgresChannelActivityStoreIntegrationTests {

    private val dataSource =
        DriverManagerDataSource(postgres.jdbcUrl, postgres.username, postgres.password)
    private val jdbc = JdbcTemplate(dataSource)
    private val namedJdbc = NamedParameterJdbcTemplate(dataSource)
    private val store = PostgresChannelActivityStore(NamedParameterJdbcTemplate(dataSource))
    private val transactions = TransactionTemplate(DataSourceTransactionManager(dataSource))

    @BeforeEach
    fun clearActivity() {
        jdbc.update("DELETE FROM channel_activity")
    }

    @Test
    fun insertsInitialActivity() {
        val outcome = record(SERVER_ID, CHANNEL_ID, 7, TIME_7)

        assertEquals(ChannelActivityUpdateOutcome.INSERTED, outcome)
        assertRow(sequence = 7, latestMessageAt = TIME_7, deleted = false)
    }

    @Test
    fun advancesOnlyForGreaterSequenceAndKeepsAdvancingTimestamp() {
        record(SERVER_ID, CHANNEL_ID, 7, TIME_7)

        assertEquals(
            ChannelActivityUpdateOutcome.ADVANCED,
            record(SERVER_ID, CHANNEL_ID, 9, TIME_9),
        )
        assertEquals(
            ChannelActivityUpdateOutcome.UNCHANGED,
            record(SERVER_ID, CHANNEL_ID, 9, LATER_TIME),
        )
        assertEquals(
            ChannelActivityUpdateOutcome.UNCHANGED,
            record(SERVER_ID, CHANNEL_ID, 8, LATER_TIME),
        )

        assertRow(sequence = 9, latestMessageAt = TIME_9, deleted = false)
    }

    @Test
    fun duplicateDeliveryIsANoOp() {
        record(SERVER_ID, CHANNEL_ID, 7, TIME_7)

        val outcome = record(SERVER_ID, CHANNEL_ID, 7, TIME_7)

        assertEquals(ChannelActivityUpdateOutcome.UNCHANGED, outcome)
        assertRow(sequence = 7, latestMessageAt = TIME_7, deleted = false)
    }

    @Test
    fun ignoredDeliveriesDoNotCreateNewRowVersions() {
        record(SERVER_ID, CHANNEL_ID, 7, TIME_7)
        val liveRowVersion = rowVersion()

        assertEquals(
            ChannelActivityUpdateOutcome.UNCHANGED,
            record(SERVER_ID, CHANNEL_ID, 7, LATER_TIME),
        )
        assertEquals(
            ChannelActivityUpdateOutcome.UNCHANGED,
            record(SERVER_ID, CHANNEL_ID, 6, LATER_TIME),
        )
        assertEquals(liveRowVersion, rowVersion())

        jdbc.update("DELETE FROM channel_activity")
        seedDeletedActivity()
        val deletedRowVersion = rowVersion()

        assertEquals(
            ChannelActivityUpdateOutcome.UNCHANGED,
            record(SERVER_ID, CHANNEL_ID, 99, LATER_TIME),
        )
        assertEquals(deletedRowVersion, rowVersion())
    }

    @Test
    fun delayedActivityCannotReviveDeletedState() {
        seedDeletedActivity()

        val outcome = record(SERVER_ID, CHANNEL_ID, 99, LATER_TIME)

        assertEquals(ChannelActivityUpdateOutcome.UNCHANGED, outcome)
        assertRow(sequence = 7, latestMessageAt = TIME_7, deleted = true)
    }

    @Test
    fun rejectsExistingChannelOwnedByAnotherServerWithoutMutation() {
        record(SERVER_ID, CHANNEL_ID, 7, TIME_7)

        assertFailsWith<ChannelServerConflictException> {
            record(OTHER_SERVER_ID, CHANNEL_ID, 9, TIME_9)
        }

        assertRow(sequence = 7, latestMessageAt = TIME_7, deleted = false)
    }

    @Test
    fun concurrentFirstDeliveriesForDifferentServersHaveOneOwnerAndOneConflict() {
        val servers = listOf(SERVER_ID, OTHER_SERVER_ID)
        val outcomes =
            Executors.newFixedThreadPool(2).use { executor ->
                executor
                    .invokeAll(
                        servers.map { serverId ->
                            java.util.concurrent.Callable {
                                runCatching { record(serverId, CHANNEL_ID, 7, TIME_7) }
                            }
                        }
                    )
                    .map { it.get() }
            }

        assertEquals(1, outcomes.count { it.getOrNull() == ChannelActivityUpdateOutcome.INSERTED })
        assertEquals(1, outcomes.count { it.exceptionOrNull() is ChannelServerConflictException })

        val winningServer =
            servers
                .zip(outcomes)
                .single { it.second.getOrNull() == ChannelActivityUpdateOutcome.INSERTED }
                .first
        assertRow(serverId = winningServer, sequence = 7, latestMessageAt = TIME_7, deleted = false)
    }

    @Test
    fun concurrentDeliveriesLeaveMaximumSequenceAndItsTimestamp() {
        val writes = (1L..20L).shuffled().map { sequence -> sequence to timestamp(sequence) }
        val ready = CountDownLatch(8)
        val startBarrier = CountDownLatch(1)
        Executors.newFixedThreadPool(8).use { executor ->
            val futures = writes.map { (sequence, createdAt) ->
                executor.submit(
                    java.util.concurrent.Callable {
                        ready.countDown()
                        startBarrier.await()
                        record(SERVER_ID, CHANNEL_ID, sequence, createdAt)
                    }
                )
            }
            try {
                assertTrue(ready.await(10, java.util.concurrent.TimeUnit.SECONDS))
            } finally {
                startBarrier.countDown()
            }
            futures.forEach { it.get() }
        }

        assertRow(sequence = 20, latestMessageAt = timestamp(20), deleted = false)
    }

    private fun seedDeletedActivity() {
        namedJdbc.update(
            """
            INSERT INTO channel_activity(
                channel_id,
                server_id,
                latest_message_sequence,
                latest_message_at,
                is_deleted,
                deleted_at,
                deletion_event_id
            ) VALUES (:channelId, :serverId, 7, :latestMessageAt, true, :deletedAt, :deletionEventId)
            """
                .trimIndent(),
            MapSqlParameterSource()
                .addValue("channelId", CHANNEL_ID)
                .addValue("serverId", SERVER_ID)
                .addValue(
                    "latestMessageAt",
                    TIME_7.atOffset(ZoneOffset.UTC),
                    Types.TIMESTAMP_WITH_TIMEZONE,
                )
                .addValue(
                    "deletedAt",
                    Instant.parse("2025-01-03T00:00:00Z").atOffset(ZoneOffset.UTC),
                    Types.TIMESTAMP_WITH_TIMEZONE,
                )
                .addValue(
                    "deletionEventId",
                    UUID.fromString("00000000-0000-0000-0000-000000000099"),
                ),
        )
    }

    private fun record(
        serverId: UUID,
        channelId: UUID,
        sequence: Long,
        latestMessageAt: Instant,
    ): ChannelActivityUpdateOutcome =
        checkNotNull(
            transactions.execute { store.record(serverId, channelId, sequence, latestMessageAt) }
        )

    private fun assertRow(
        serverId: UUID = SERVER_ID,
        sequence: Long,
        latestMessageAt: Instant,
        deleted: Boolean,
    ) {
        val row =
            jdbc
                .query(
                    """
                    SELECT server_id, latest_message_sequence, latest_message_at, is_deleted
                    FROM channel_activity
                    WHERE channel_id = ?
                    """
                        .trimIndent(),
                    { result, _ ->
                        listOf(
                            result.getObject("server_id", UUID::class.java),
                            result.getLong("latest_message_sequence"),
                            result
                                .getObject("latest_message_at", OffsetDateTime::class.java)
                                .toInstant(),
                            result.getBoolean("is_deleted"),
                        )
                    },
                    CHANNEL_ID,
                )
                .single()
        assertEquals(serverId, row[0])
        assertEquals(sequence, row[1])
        assertEquals(latestMessageAt, row[2])
        assertEquals(deleted, row[3])
    }

    private fun rowVersion(): String =
        jdbc.queryForObject(
            "SELECT xmin::text FROM channel_activity WHERE channel_id = ?",
            String::class.java,
            CHANNEL_ID,
        ) ?: error("Channel activity row is missing")

    private fun timestamp(sequence: Long): Instant =
        Instant.parse("2025-01-02T03:04:${sequence.toString().padStart(2, '0')}Z")

    companion object {
        private const val RUNTIME_ROLE = "notifications_activity_test"
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val OTHER_SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000011")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val TIME_7 = Instant.parse("2025-01-02T03:04:07Z")
        private val TIME_9 = Instant.parse("2025-01-02T03:04:09Z")
        private val LATER_TIME = Instant.parse("2025-01-04T00:00:00Z")

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:17.9-bookworm"))
                .withDatabaseName("discordia_notifications_activity_test")

        @JvmStatic
        @BeforeAll
        fun migrate() {
            DriverManager.getConnection(postgres.jdbcUrl, postgres.username, postgres.password)
                .use { connection ->
                    connection.createStatement().use { statement ->
                        statement.execute("CREATE ROLE $RUNTIME_ROLE")
                    }
                }
            Flyway.configure()
                .dataSource(postgres.jdbcUrl, postgres.username, postgres.password)
                .locations("classpath:db/migration")
                .placeholders(mapOf("runtime_role" to RUNTIME_ROLE))
                .load()
                .migrate()
        }
    }
}
