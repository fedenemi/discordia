package org.discordia.notifications.persistence

import java.sql.DriverManager
import java.time.Instant
import java.time.OffsetDateTime
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import org.discordia.notifications.application.MembershipStateConflictException
import org.discordia.notifications.application.MembershipUpdateOutcome
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.jdbc.datasource.DataSourceTransactionManager
import org.springframework.jdbc.datasource.DriverManagerDataSource
import org.springframework.transaction.support.TransactionTemplate
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

@Testcontainers(disabledWithoutDocker = true)
class PostgresMembershipStoreIntegrationTests {

    private val dataSource =
        DriverManagerDataSource(postgres.jdbcUrl, postgres.username, postgres.password)
    private val jdbc = JdbcTemplate(dataSource)
    private val store = PostgresMembershipStore(NamedParameterJdbcTemplate(dataSource))
    private val transaction = TransactionTemplate(DataSourceTransactionManager(dataSource))

    @BeforeEach
    fun clearProjection() {
        jdbc.execute("DROP TRIGGER IF EXISTS fail_channel_read_delete ON channel_reads")
        jdbc.execute("DROP FUNCTION IF EXISTS fail_channel_read_delete()")
        jdbc.update("DELETE FROM channel_reads")
        jdbc.update("DELETE FROM membership_read_scopes")
        jdbc.update("DELETE FROM channel_activity")
    }

    @Test
    fun createsActiveScopesForOwnerAndOrdinaryMemberPresence() {
        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 1, changedAt = TIME_1),
        )
        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(
                OTHER_USER_ID,
                MEMBER_MEMBERSHIP_ID,
                present = true,
                version = 1,
                changedAt = TIME_1,
            ),
        )

        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 1, active = true, changedAt = TIME_1)
        assertScope(MEMBER_MEMBERSHIP_ID, OTHER_USER_ID, 1, active = true, changedAt = TIME_1)
        assertEquals(2, scopeCount())
        assertEquals(0, readCount(), "presence must not create per-channel eligibility rows")
    }

    @Test
    fun appliesHigherVersionsAndIgnoresDuplicateAndReorderedDelivery() {
        apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 2, changedAt = TIME_2)

        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 4, changedAt = TIME_4),
        )
        val rowVersion = scopeRowVersion(OWNER_MEMBERSHIP_ID)
        assertEquals(
            MembershipUpdateOutcome.UNCHANGED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 4, changedAt = TIME_4),
        )
        assertEquals(
            MembershipUpdateOutcome.UNCHANGED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = false, version = 3, changedAt = TIME_3),
        )

        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 4, active = true, changedAt = TIME_4)
        assertEquals(rowVersion, scopeRowVersion(OWNER_MEMBERSHIP_ID))
    }

    @Test
    fun roundsSubMicrosecondTimestampForExactDuplicateDelivery() {
        val input = Instant.parse("2025-01-02T03:04:05.123456789Z")
        val normalized = Instant.parse("2025-01-02T03:04:05.123457Z")

        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 8, changedAt = input),
        )
        val rowVersion = scopeRowVersion(OWNER_MEMBERSHIP_ID)

        assertEquals(
            MembershipUpdateOutcome.UNCHANGED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 8, changedAt = input),
        )

        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 8, active = true, changedAt = normalized)
        assertEquals(rowVersion, scopeRowVersion(OWNER_MEMBERSHIP_ID))
    }

    @Test
    fun roundsHalfMicrosecondAtSecondBoundaryIntoNextSecond() {
        val input = Instant.parse("2025-01-02T03:04:05.999999500Z")

        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 9, changedAt = input),
        )

        assertScope(
            OWNER_MEMBERSHIP_ID,
            USER_ID,
            9,
            active = true,
            changedAt = Instant.parse("2025-01-02T03:04:06Z"),
        )
    }

    @Test
    fun equalVersionTimestampDifferingByOneMicrosecondRemainsAConflict() {
        val first = Instant.parse("2025-01-02T03:04:05.123456Z")
        val different = Instant.parse("2025-01-02T03:04:05.123457Z")

        apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 10, changedAt = first)
        val before = projectionSnapshot()

        assertFailsWith<MembershipStateConflictException> {
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 10, changedAt = different)
        }

        assertEquals(before, projectionSnapshot())
    }

    @Test
    fun recordsLeaveBeforeJoinAsTombstoneAndFencesDelayedJoin() {
        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = false, version = 5, changedAt = TIME_5),
        )
        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 5, active = false, changedAt = TIME_5)

        assertEquals(
            MembershipUpdateOutcome.UNCHANGED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 4, changedAt = TIME_4),
        )
        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 5, active = false, changedAt = TIME_5)
    }

    @Test
    fun neverReactivatesAnInactiveMembershipId() {
        apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 1, changedAt = TIME_1)
        apply(USER_ID, OWNER_MEMBERSHIP_ID, present = false, version = 2, changedAt = TIME_2)

        assertFailsWith<MembershipStateConflictException> {
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 3, changedAt = TIME_3)
        }

        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 2, active = false, changedAt = TIME_2)
    }

    @Test
    fun departureDeletesChannelReadsInTheSameCommit() {
        seedActiveScopeAndRead(OWNER_MEMBERSHIP_ID, USER_ID, version = 1, changedAt = TIME_1)

        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = false, version = 2, changedAt = TIME_2),
        )

        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 2, active = false, changedAt = TIME_2)
        assertEquals(0, readCount())
    }

    @Test
    fun higherVersionNewIdFencesOldIncarnationAndItsReads() {
        seedActiveScopeAndRead(OWNER_MEMBERSHIP_ID, USER_ID, version = 3, changedAt = TIME_3)

        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(USER_ID, REJOIN_MEMBERSHIP_ID, present = true, version = 4, changedAt = TIME_4),
        )

        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 3, active = false, changedAt = TIME_4)
        assertScope(REJOIN_MEMBERSHIP_ID, USER_ID, 4, active = true, changedAt = TIME_4)
        assertEquals(0, readCount())
        assertEquals(1, activeScopeCount(USER_ID))
    }

    @Test
    fun permitsRejoinOnlyWithANewMembershipIdAndHigherVersion() {
        apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 1, changedAt = TIME_1)
        apply(USER_ID, OWNER_MEMBERSHIP_ID, present = false, version = 2, changedAt = TIME_2)

        assertEquals(
            MembershipUpdateOutcome.APPLIED,
            apply(USER_ID, REJOIN_MEMBERSHIP_ID, present = true, version = 3, changedAt = TIME_3),
        )

        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 2, active = false, changedAt = TIME_2)
        assertScope(REJOIN_MEMBERSHIP_ID, USER_ID, 3, active = true, changedAt = TIME_3)
    }

    @Test
    fun equalVersionConflictDoesNotMutateAnything() {
        seedActiveScopeAndRead(OWNER_MEMBERSHIP_ID, USER_ID, version = 7, changedAt = TIME_4)
        val before = projectionSnapshot()

        assertFailsWith<MembershipStateConflictException> {
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = false, version = 7, changedAt = TIME_5)
        }
        assertEquals(before, projectionSnapshot())

        assertFailsWith<MembershipStateConflictException> {
            apply(USER_ID, REJOIN_MEMBERSHIP_ID, present = true, version = 7, changedAt = TIME_4)
        }
        assertEquals(before, projectionSnapshot())

        assertFailsWith<MembershipStateConflictException> {
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 7, changedAt = TIME_5)
        }
        assertEquals(before, projectionSnapshot())
    }

    @Test
    fun membershipIdReuseAcrossAnotherUserOrServerDoesNotMutateAnything() {
        apply(USER_ID, OWNER_MEMBERSHIP_ID, present = true, version = 1, changedAt = TIME_1)
        val before = projectionSnapshot()

        assertFailsWith<MembershipStateConflictException> {
            apply(
                OTHER_USER_ID,
                OWNER_MEMBERSHIP_ID,
                present = true,
                version = 2,
                changedAt = TIME_2,
            )
        }
        assertEquals(before, projectionSnapshot())

        assertFailsWith<MembershipStateConflictException> {
            apply(
                userId = USER_ID,
                membershipId = OWNER_MEMBERSHIP_ID,
                present = true,
                version = 2,
                changedAt = TIME_2,
                serverId = OTHER_SERVER_ID,
            )
        }
        assertEquals(before, projectionSnapshot())
    }

    @Test
    @Timeout(30)
    fun concurrentDeliveriesPreserveHighestVersionAndOneActiveIncarnation() {
        val changes =
            listOf(
                Change(OWNER_MEMBERSHIP_ID, true, 1, TIME_1),
                Change(OWNER_MEMBERSHIP_ID, false, 2, TIME_2),
                Change(REJOIN_MEMBERSHIP_ID, true, 3, TIME_3),
                Change(REJOIN_MEMBERSHIP_ID, false, 4, TIME_4),
                Change(LATEST_MEMBERSHIP_ID, true, 5, TIME_5),
            )
        val ready = CountDownLatch(changes.size)
        val start = CountDownLatch(1)

        Executors.newFixedThreadPool(changes.size).use { executor ->
            val futures =
                changes.shuffled().map { change ->
                    executor.submit {
                        ready.countDown()
                        start.await()
                        apply(
                            USER_ID,
                            change.membershipId,
                            change.present,
                            change.version,
                            change.changedAt,
                        )
                    }
                }
            assertTrue(ready.await(10, TimeUnit.SECONDS))
            start.countDown()
            futures.forEach { it.get(15, TimeUnit.SECONDS) }
        }

        assertScope(LATEST_MEMBERSHIP_ID, USER_ID, 5, active = true, changedAt = TIME_5)
        assertEquals(5, highestVersion(USER_ID))
        assertTrue(activeScopeCount(USER_ID) <= 1)
    }

    @Test
    fun scopeChangeAndReadDeletionRollBackTogether() {
        seedActiveScopeAndRead(OWNER_MEMBERSHIP_ID, USER_ID, version = 1, changedAt = TIME_1)
        installFailingDeleteTrigger()
        val before = projectionSnapshot()

        assertFails {
            apply(USER_ID, OWNER_MEMBERSHIP_ID, present = false, version = 2, changedAt = TIME_2)
        }

        assertEquals(before, projectionSnapshot())
        assertEquals(1, readCount())
        assertScope(OWNER_MEMBERSHIP_ID, USER_ID, 1, active = true, changedAt = TIME_1)
    }

    private fun apply(
        userId: UUID,
        membershipId: UUID,
        present: Boolean,
        version: Long,
        changedAt: Instant,
        serverId: UUID = SERVER_ID,
    ): MembershipUpdateOutcome =
        checkNotNull(
            transaction.execute {
                store.apply(serverId, userId, membershipId, present, version, changedAt)
            }
        )

    private fun seedActiveScopeAndRead(
        membershipId: UUID,
        userId: UUID,
        version: Long,
        changedAt: Instant,
    ) {
        jdbc.update(
            """
            INSERT INTO membership_read_scopes(
                membership_id, server_id, user_id, access_version, is_active, changed_at, removed_at
            ) VALUES (?, ?, ?, ?, true, ?, NULL)
            """
                .trimIndent(),
            membershipId,
            SERVER_ID,
            userId,
            version,
            OffsetDateTime.ofInstant(changedAt, java.time.ZoneOffset.UTC),
        )
        jdbc.update(
            """
            INSERT INTO channel_activity(channel_id, server_id, latest_message_sequence)
            VALUES (?, ?, 10)
            """
                .trimIndent(),
            CHANNEL_ID,
            SERVER_ID,
        )
        jdbc.update(
            """
            INSERT INTO channel_reads(membership_id, channel_id, server_id, read_sequence, read_at)
            VALUES (?, ?, ?, 8, ?)
            """
                .trimIndent(),
            membershipId,
            CHANNEL_ID,
            SERVER_ID,
            OffsetDateTime.ofInstant(changedAt, java.time.ZoneOffset.UTC),
        )
    }

    private fun installFailingDeleteTrigger() {
        jdbc.execute(
            """
            CREATE FUNCTION fail_channel_read_delete() RETURNS trigger AS ${'$'}${'$'}
            BEGIN
                RAISE EXCEPTION 'injected channel_reads deletion failure';
            END;
            ${'$'}${'$'} LANGUAGE plpgsql
            """
                .trimIndent()
        )
        jdbc.execute(
            """
            CREATE TRIGGER fail_channel_read_delete
            BEFORE DELETE ON channel_reads
            FOR EACH ROW EXECUTE FUNCTION fail_channel_read_delete()
            """
                .trimIndent()
        )
    }

    private fun assertScope(
        membershipId: UUID,
        userId: UUID,
        version: Long,
        active: Boolean,
        changedAt: Instant,
    ) {
        val scope =
            jdbc
                .query(
                    """
                    SELECT server_id, user_id, access_version, is_active, changed_at, removed_at
                    FROM membership_read_scopes WHERE membership_id = ?
                    """
                        .trimIndent(),
                    { row, _ ->
                        Scope(
                            row.getObject("server_id", UUID::class.java),
                            row.getObject("user_id", UUID::class.java),
                            row.getLong("access_version"),
                            row.getBoolean("is_active"),
                            row.getObject("changed_at", OffsetDateTime::class.java).toInstant(),
                            row.getObject("removed_at", OffsetDateTime::class.java)?.toInstant(),
                        )
                    },
                    membershipId,
                )
                .single()

        assertEquals(SERVER_ID, scope.serverId)
        assertEquals(userId, scope.userId)
        assertEquals(version, scope.version)
        assertEquals(active, scope.active)
        assertEquals(changedAt, scope.changedAt)
        if (active) assertEquals(null, scope.removedAt)
        else assertEquals(changedAt, scope.removedAt)
    }

    private fun scopeCount(): Int =
        checkNotNull(
            jdbc.queryForObject("SELECT count(*) FROM membership_read_scopes", Int::class.java)
        )

    private fun readCount(): Int =
        checkNotNull(jdbc.queryForObject("SELECT count(*) FROM channel_reads", Int::class.java))

    private fun activeScopeCount(userId: UUID): Int =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT count(*) FROM membership_read_scopes WHERE user_id = ? AND server_id = ? AND is_active",
                Int::class.java,
                userId,
                SERVER_ID,
            )
        )

    private fun highestVersion(userId: UUID): Long =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT max(access_version) FROM membership_read_scopes WHERE user_id = ? AND server_id = ?",
                Long::class.java,
                userId,
                SERVER_ID,
            )
        )

    private fun scopeRowVersion(membershipId: UUID): String =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT xmin::text FROM membership_read_scopes WHERE membership_id = ?",
                String::class.java,
                membershipId,
            )
        )

    private fun projectionSnapshot(): List<List<Any?>> =
        jdbc.query(
            """
            SELECT membership_id::text, server_id::text, user_id::text, access_version,
                   is_active, changed_at::text, removed_at::text
            FROM membership_read_scopes
            ORDER BY membership_id
            """
                .trimIndent()
        ) { row, _ ->
            (1..7).map { column -> row.getObject(column) }
        } +
            jdbc.query(
                """
                SELECT membership_id::text, channel_id::text, server_id::text,
                       read_sequence, read_at::text, NULL, NULL
                FROM channel_reads
                ORDER BY membership_id, channel_id
                """
                    .trimIndent()
            ) { row, _ ->
                (1..7).map { column -> row.getObject(column) }
            }

    private data class Scope(
        val serverId: UUID,
        val userId: UUID,
        val version: Long,
        val active: Boolean,
        val changedAt: Instant,
        val removedAt: Instant?,
    )

    private data class Change(
        val membershipId: UUID,
        val present: Boolean,
        val version: Long,
        val changedAt: Instant,
    )

    companion object {
        private const val RUNTIME_ROLE = "notifications_membership_test"
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val OTHER_SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000011")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val OTHER_USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000012")
        private val OWNER_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val MEMBER_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000013")
        private val REJOIN_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val LATEST_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000005")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000006")
        private val TIME_1 = Instant.parse("2025-01-02T03:04:01Z")
        private val TIME_2 = Instant.parse("2025-01-02T03:04:02Z")
        private val TIME_3 = Instant.parse("2025-01-02T03:04:03Z")
        private val TIME_4 = Instant.parse("2025-01-02T03:04:04Z")
        private val TIME_5 = Instant.parse("2025-01-02T03:04:05Z")

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_membership_test")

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
