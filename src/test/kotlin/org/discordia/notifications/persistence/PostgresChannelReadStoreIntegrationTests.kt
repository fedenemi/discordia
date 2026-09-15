package org.discordia.notifications.persistence

import java.sql.DriverManager
import java.time.Clock
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelActivityUpdateOutcome
import org.discordia.notifications.application.ChannelNotFoundException
import org.discordia.notifications.application.ChannelReadAdvanceOutcome
import org.discordia.notifications.application.ChannelReadAdvanceResult
import org.discordia.notifications.application.ProjectionSynchronizationException
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.jdbc.datasource.DriverManagerDataSource
import org.springframework.jdbc.support.JdbcTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

@Testcontainers(disabledWithoutDocker = true)
class PostgresChannelReadStoreIntegrationTests {

    private val dataSource =
        DriverManagerDataSource(postgres.jdbcUrl, postgres.username, postgres.password)
    private val jdbc = JdbcTemplate(dataSource)
    private val clock = MutableClock(READ_TIME_1)
    private val store = PostgresChannelReadStore(NamedParameterJdbcTemplate(dataSource), clock)
    private val transactions = TransactionTemplate(JdbcTransactionManager(dataSource))
    private val activity = PostgresChannelActivityStore(NamedParameterJdbcTemplate(dataSource))
    private val memberships = PostgresMembershipStore(NamedParameterJdbcTemplate(dataSource))

    @BeforeEach
    fun clearState() {
        jdbc.update("DELETE FROM channel_reads")
        jdbc.update("DELETE FROM channel_activity")
        jdbc.update("DELETE FROM membership_read_scopes")
        clock.instant = READ_TIME_1
    }

    @Test
    fun createsInitialReadForCurrentActiveMembership() {
        seedActiveScope()
        seedActivity(sequence = 42)

        val result = advance(sequence = 42)

        assertEquals(ChannelReadAdvanceOutcome.ADVANCED, result.outcome)
        assertEquals(42, result.effectiveReadSequence)
        assertEquals(ReadRow(MEMBERSHIP_ID, SERVER_ID, 42, READ_TIME_1), readRow())
    }

    @Test
    fun greaterSequenceAdvancesSequenceAndTimestamp() {
        seedActiveScope()
        seedActivity(sequence = 43)
        advance(sequence = 42)
        val originalVersion = readRowVersion()
        clock.instant = READ_TIME_2

        assertEquals(ChannelReadAdvanceOutcome.ADVANCED, advance(sequence = 43).outcome)

        assertEquals(ReadRow(MEMBERSHIP_ID, SERVER_ID, 43, READ_TIME_2), readRow())
        assertNotEquals(originalVersion, readRowVersion())
    }

    @Test
    fun equalDuplicateAndOlderSequencesDoNotRewriteRow() {
        seedActiveScope()
        seedActivity(sequence = 43)
        advance(sequence = 42)
        val original = readRow()
        val originalVersion = readRowVersion()
        clock.instant = READ_TIME_2

        assertEquals(ChannelReadAdvanceOutcome.UNCHANGED, advance(sequence = 42).outcome)
        assertEquals(ChannelReadAdvanceOutcome.UNCHANGED, advance(sequence = 41).outcome)

        assertEquals(original, readRow())
        assertEquals(originalVersion, readRowVersion())
    }

    @Test
    fun rejectsInactiveStaleSupersededAndIncorrectlyVersionedScopes() {
        val cases =
            listOf(
                ScopeCase(active = false, membershipId = MEMBERSHIP_ID, version = 7),
                ScopeCase(active = true, membershipId = MEMBERSHIP_ID, version = 8),
                ScopeCase(active = true, membershipId = OTHER_MEMBERSHIP_ID, version = 8),
            )

        cases.forEach { case ->
            clearState()
            seedScope(case.membershipId, case.version, case.active)
            seedActivity(sequence = 42)

            assertFailsWith<ProjectionSynchronizationException>(case.toString()) {
                advance(sequence = 42)
            }
            assertEquals(0, readCount(), case.toString())
        }

        clearState()
        seedScope(MEMBERSHIP_ID, version = 7, active = true)
        seedScope(OTHER_MEMBERSHIP_ID, version = 7, active = true)
        seedActivity(sequence = 42)

        assertFailsWith<ProjectionSynchronizationException> { advance(sequence = 42) }
        assertEquals(0, readCount())
    }

    @Test
    fun departureDeletesReadsTransactionally() {
        seedActiveScope()
        seedActivity(sequence = 42)
        advance(sequence = 42)

        transactions.executeWithoutResult {
            memberships.apply(SERVER_ID, USER_ID, MEMBERSHIP_ID, false, 8, DEPARTURE_TIME)
        }

        assertEquals(0, readCount())
        assertEquals(false, active(MEMBERSHIP_ID))
    }

    @Test
    fun rejoinUsesNewMembershipAndCannotInheritPriorProgress() {
        seedActiveScope()
        seedActivity(sequence = 42)
        advance(sequence = 42)
        transactions.executeWithoutResult {
            memberships.apply(SERVER_ID, USER_ID, MEMBERSHIP_ID, false, 8, DEPARTURE_TIME)
            memberships.apply(SERVER_ID, USER_ID, OTHER_MEMBERSHIP_ID, true, 9, REJOIN_TIME)
        }

        assertFailsWith<ProjectionSynchronizationException> { advance(sequence = 42) }
        val result = advance(membershipId = OTHER_MEMBERSHIP_ID, accessVersion = 9, sequence = 42)

        assertEquals(ChannelReadAdvanceOutcome.ADVANCED, result.outcome)
        assertEquals(OTHER_MEMBERSHIP_ID, readRow(OTHER_MEMBERSHIP_ID).membershipId)
        assertEquals(1, readCount())
    }

    @Test
    fun rejectsForeignServerAndTombstonedChannels() {
        seedActiveScope()
        seedActivity(serverId = OTHER_SERVER_ID, sequence = 42)

        assertFailsWith<ChannelNotFoundException> { advance(sequence = 42) }
        assertEquals(0, readCount())

        clearState()
        seedActiveScope()
        seedDeletedActivity()

        assertFailsWith<ChannelNotFoundException> { advance(sequence = 42) }
        assertEquals(0, readCount())
    }

    @Test
    fun missingActivityIsProjectionLagWithoutPlaceholderOrRead() {
        seedActiveScope()

        assertFailsWith<ProjectionSynchronizationException> { advance(sequence = 42) }

        assertEquals(0, activityCount())
        assertEquals(0, readCount())
    }

    @Test
    fun localActivityAheadOfConfirmedCutoffRemainsUnread() {
        seedActiveScope()
        seedActivity(sequence = 43)

        advance(sequence = 42)

        assertEquals(42, readRow().sequence)
        assertEquals(43, activitySequence())
        assertTrue(activitySequence() > readRow().sequence)
    }

    @Test
    fun surroundingRollbackLeavesNoPlaceholderOrRead() {
        seedActiveScope()
        seedActivity(sequence = 42)

        assertFailsWith<ForcedRollback> {
            transactions.executeWithoutResult {
                store.advance(USER_ID, SERVER_ID, MEMBERSHIP_ID, 7, CHANNEL_ID, 42)
                throw ForcedRollback()
            }
        }

        assertEquals(0, readCount())
        assertEquals(1, activityCount())
    }

    @Test
    @Timeout(20)
    fun concurrentReadsForAdjacentSequencesFinishAtTheGreatestSequence() {
        seedActiveScope()
        seedActivity(sequence = 43)
        val start = CountDownLatch(1)

        Executors.newFixedThreadPool(2).use { executor ->
            val futures =
                listOf(42L, 43L).map { sequence ->
                    executor.submit {
                        start.await()
                        advance(sequence = sequence)
                    }
                }
            start.countDown()
            futures.forEach { it.get(10, TimeUnit.SECONDS) }
        }

        assertEquals(43, readRow().sequence)
    }

    @Test
    fun delayedLowerRequestCannotMoveProgressBackward() {
        seedActiveScope()
        seedActivity(sequence = 43)
        clock.instant = READ_TIME_2
        advance(sequence = 43)
        val highWater = readRow()
        val rowVersion = readRowVersion()
        clock.instant = READ_TIME_3

        assertEquals(ChannelReadAdvanceOutcome.UNCHANGED, advance(sequence = 42).outcome)

        assertEquals(highWater, readRow())
        assertEquals(rowVersion, readRowVersion())
    }

    @Test
    @Timeout(20)
    fun concurrentLaterActivityAfterReadCutoffRemainsUnread() {
        seedActiveScope()
        seedActivity(sequence = 42)
        val start = CountDownLatch(1)

        Executors.newFixedThreadPool(2).use { executor ->
            val read =
                executor.submit(
                    java.util.concurrent.Callable {
                        start.await()
                        advance(sequence = 42)
                    }
                )
            val message =
                executor.submit(
                    java.util.concurrent.Callable {
                        start.await()
                        checkNotNull(
                            transactions.execute {
                                activity.record(SERVER_ID, CHANNEL_ID, 43, MESSAGE_TIME)
                            }
                        )
                    }
                )
            start.countDown()
            read.get(10, TimeUnit.SECONDS)
            assertTrue(
                message.get(10, TimeUnit.SECONDS) in
                    listOf(
                        ChannelActivityUpdateOutcome.INSERTED,
                        ChannelActivityUpdateOutcome.ADVANCED,
                    )
            )
        }

        assertEquals(42, readRow().sequence)
        assertEquals(43, activitySequence())
        assertTrue(activitySequence() > readRow().sequence)
    }

    @Test
    @Timeout(20)
    fun concurrentDepartureAndMarkReadNeverLeaveReadUnderInactiveScope() {
        seedActiveScope()
        seedActivity(sequence = 42)
        val start = CountDownLatch(1)

        Executors.newFixedThreadPool(2).use { executor ->
            val read = executor.submit {
                start.await()
                runCatching { advance(sequence = 42) }
            }
            val departure = executor.submit {
                start.await()
                transactions.executeWithoutResult {
                    memberships.apply(SERVER_ID, USER_ID, MEMBERSHIP_ID, false, 8, DEPARTURE_TIME)
                }
            }
            start.countDown()
            read.get(10, TimeUnit.SECONDS)
            departure.get(10, TimeUnit.SECONDS)
        }

        assertEquals(false, active(MEMBERSHIP_ID))
        assertEquals(0, readCount())
    }

    @Test
    @Timeout(20)
    fun confirmedProgressCanPrecedeLaterActivityProjection() {
        seedActiveScope()
        seedActivity(sequence = 41)

        assertEquals(ChannelReadAdvanceOutcome.ADVANCED, advance(sequence = 42).outcome)
        transactions.execute { activity.record(SERVER_ID, CHANNEL_ID, 43, MESSAGE_TIME) }

        assertEquals(43, activitySequence())
        assertEquals(42, readRow().sequence)
    }

    @Test
    @Timeout(20)
    fun waitsForMembershipLockBeforeAcquiringChannelLock() {
        seedActiveScope()
        seedActivity(sequence = 42)
        val markResult = AtomicReference<Result<ChannelReadAdvanceResult>>()
        val membershipLocked = CountDownLatch(1)

        DriverManager.getConnection(postgres.jdbcUrl, postgres.username, postgres.password).use {
            blocker ->
            blocker.autoCommit = false
            blocker
                .prepareStatement(
                    "SELECT 1 FROM membership_read_scopes WHERE membership_id = ? FOR UPDATE"
                )
                .use { statement ->
                    statement.setObject(1, MEMBERSHIP_ID)
                    statement.executeQuery().use { result -> assertTrue(result.next()) }
                }
            membershipLocked.countDown()

            Executors.newSingleThreadExecutor().use { executor ->
                val future = executor.submit {
                    membershipLocked.await()
                    markResult.set(runCatching { advance(sequence = 42) })
                }
                Thread.sleep(150)

                DriverManager.getConnection(postgres.jdbcUrl, postgres.username, postgres.password)
                    .use { observer ->
                        observer.autoCommit = false
                        val acquired =
                            observer
                                .prepareStatement(
                                    "SELECT pg_try_advisory_xact_lock(" +
                                        "hashtextextended(CAST(? AS text), 0))"
                                )
                                .use { statement ->
                                    statement.setObject(1, CHANNEL_ID)
                                    statement.executeQuery().use { result ->
                                        assertTrue(result.next())
                                        result.getBoolean(1)
                                    }
                                }
                        assertTrue(acquired, "channel lock was acquired before membership lock")
                        observer.rollback()
                    }

                blocker.commit()
                future.get(10, TimeUnit.SECONDS)
            }
        }

        markResult.get().getOrThrow()
    }

    private fun advance(
        membershipId: UUID = MEMBERSHIP_ID,
        accessVersion: Long = 7,
        sequence: Long,
    ): ChannelReadAdvanceResult = transactions.execute {
        store.advance(USER_ID, SERVER_ID, membershipId, accessVersion, CHANNEL_ID, sequence)
    }

    private fun seedActiveScope() = seedScope(MEMBERSHIP_ID, version = 7, active = true)

    private fun seedScope(membershipId: UUID, version: Long, active: Boolean) {
        jdbc.update(
            """
            INSERT INTO membership_read_scopes(
                membership_id, server_id, user_id, access_version, is_active, changed_at, removed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """
                .trimIndent(),
            membershipId,
            SERVER_ID,
            USER_ID,
            version,
            active,
            MEMBERSHIP_TIME.atOffset(ZoneOffset.UTC),
            if (active) null else DEPARTURE_TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun seedActivity(serverId: UUID = SERVER_ID, sequence: Long) {
        jdbc.update(
            "INSERT INTO channel_activity(" +
                "channel_id, server_id, latest_message_sequence, latest_message_at" +
                ") VALUES (?, ?, ?, ?)",
            CHANNEL_ID,
            serverId,
            sequence,
            MESSAGE_TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun seedDeletedActivity() {
        jdbc.update(
            """
            INSERT INTO channel_activity(
                channel_id, server_id, latest_message_sequence, latest_message_at,
                is_deleted, deleted_at, deletion_event_id
            ) VALUES (?, ?, 42, ?, true, ?, ?)
            """
                .trimIndent(),
            CHANNEL_ID,
            SERVER_ID,
            MESSAGE_TIME.atOffset(ZoneOffset.UTC),
            DEPARTURE_TIME.atOffset(ZoneOffset.UTC),
            DELETION_EVENT_ID,
        )
    }

    private fun readRow(membershipId: UUID = MEMBERSHIP_ID): ReadRow =
        jdbc
            .query(
                "SELECT membership_id, server_id, read_sequence, read_at " +
                    "FROM channel_reads WHERE membership_id = ? AND channel_id = ?",
                { row, _ ->
                    ReadRow(
                        row.getObject("membership_id", UUID::class.java),
                        row.getObject("server_id", UUID::class.java),
                        row.getLong("read_sequence"),
                        row.getTimestamp("read_at").toInstant(),
                    )
                },
                membershipId,
                CHANNEL_ID,
            )
            .single()

    private fun readRowVersion(): String =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT xmin::text FROM channel_reads " +
                    "WHERE membership_id = ? AND channel_id = ?",
                String::class.java,
                MEMBERSHIP_ID,
                CHANNEL_ID,
            )
        )

    private fun readCount(): Int =
        checkNotNull(jdbc.queryForObject("SELECT count(*) FROM channel_reads", Int::class.java))

    private fun activityCount(): Int =
        checkNotNull(jdbc.queryForObject("SELECT count(*) FROM channel_activity", Int::class.java))

    private fun activitySequence(): Long =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT latest_message_sequence FROM channel_activity WHERE channel_id = ?",
                Long::class.java,
                CHANNEL_ID,
            )
        )

    private fun active(membershipId: UUID): Boolean =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT is_active FROM membership_read_scopes WHERE membership_id = ?",
                Boolean::class.java,
                membershipId,
            )
        )

    private data class ScopeCase(val active: Boolean, val membershipId: UUID, val version: Long)

    private data class ReadRow(
        val membershipId: UUID,
        val serverId: UUID,
        val sequence: Long,
        val readAt: Instant,
    )

    private class ForcedRollback : RuntimeException()

    private class MutableClock(var instant: Instant) : Clock() {
        override fun getZone(): ZoneId = ZoneId.of("UTC")

        override fun withZone(zone: ZoneId): Clock = this

        override fun instant(): Instant = instant
    }

    companion object {
        private const val RUNTIME_ROLE = "notifications_channel_read_test"
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val OTHER_SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000012")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val OTHER_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000013")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val DELETION_EVENT_ID = UUID.fromString("00000000-0000-0000-0000-000000000005")
        private val MEMBERSHIP_TIME = Instant.parse("2025-01-02T03:00:00Z")
        private val MESSAGE_TIME = Instant.parse("2025-01-02T03:04:00Z")
        private val READ_TIME_1 = Instant.parse("2025-01-02T03:05:00Z")
        private val READ_TIME_2 = Instant.parse("2025-01-02T03:06:00Z")
        private val READ_TIME_3 = Instant.parse("2025-01-02T03:07:00Z")
        private val DEPARTURE_TIME = Instant.parse("2025-01-02T03:08:00Z")
        private val REJOIN_TIME = Instant.parse("2025-01-02T03:09:00Z")

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_channel_read_test")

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
