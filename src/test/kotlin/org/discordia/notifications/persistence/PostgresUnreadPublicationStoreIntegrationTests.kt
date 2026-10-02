package org.discordia.notifications.persistence

import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import org.discordia.notifications.CHANNEL
import org.discordia.notifications.MEMBERSHIP
import org.discordia.notifications.SERVER
import org.discordia.notifications.USER
import org.discordia.notifications.UnreadPublicationDatabase
import org.discordia.notifications.activityScope
import org.discordia.notifications.application.UnreadPublicationCapacityException
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.readScope
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout

/** Exercises the coalescing/admission boundary with actual transactions, locks and constraints. */
@Timeout(30)
class PostgresUnreadPublicationStoreIntegrationTests {
    private val store
        get() = PostgresUnreadPublicationStore(database.namedJdbc)

    @BeforeEach fun reset() = database.clear()

    @Test
    fun coalescingKeepsEpochButRenewsRevisionIdAndPreservesOldestPendingAge() {
        val first = database.transaction { store.record(activityScope()) }
        val age =
            database.jdbc.queryForObject(
                "SELECT pending_since FROM unread_publication_outbox",
                java.sql.Timestamp::class.java,
            )
        val second = database.transaction { store.record(activityScope()) }
        assertEquals(1L, first.scopeRevision)
        assertEquals(2L, second.scopeRevision)
        assertEquals(first.scopeEpoch, second.scopeEpoch)
        assertNotEquals(first.publicationId, second.publicationId)
        assertEquals(1L, database.pendingCount())
        assertEquals(
            age,
            database.jdbc.queryForObject(
                "SELECT pending_since FROM unread_publication_outbox",
                java.sql.Timestamp::class.java,
            ),
        )
        assertEquals(listOf(second), store.findPending(10))
    }

    @Test
    fun rollbackLeavesNeitherAuthoritativeStateNorOutboxMetadata() {
        database.transactions.executeWithoutResult { status ->
            database.seedActivity()
            store.record(activityScope())
            status.setRollbackOnly()
        }
        assertEquals(
            0L,
            database.jdbc.queryForObject("SELECT count(*) FROM channel_activity", Long::class.java),
        )
        assertEquals(0L, database.pendingCount())
    }

    @Test
    fun pendingRevisionIsInvisibleToAnotherConnectionBeforeCommit() {
        database.transactions.executeWithoutResult {
            database.seedActivity()
            store.record(activityScope())
            database.dataSource.connection.use { connection ->
                connection.createStatement().use { statement ->
                    statement
                        .executeQuery(
                            "SELECT (SELECT count(*) FROM channel_activity), (SELECT count(*) FROM unread_publication_outbox)"
                        )
                        .use { rows ->
                            assertTrue(rows.next())
                            assertEquals(0L, rows.getLong(1))
                            assertEquals(0L, rows.getLong(2))
                        }
                }
            }
        }
        assertEquals(1L, database.pendingCount())
    }

    @Test
    fun oldConfirmWrongEpochAndWrongPublicationIdCannotClearNewWork() {
        val first = database.transaction { store.record(activityScope()) }
        val second = database.transaction { store.record(activityScope()) }
        store.markPublished(first)
        assertEquals(listOf(second), store.findPending(10))
        store.markPublished(second.copy(scopeEpoch = UUID.randomUUID()))
        store.markPublished(second.copy(publicationId = UUID.randomUUID()))
        assertEquals(listOf(second), store.findPending(10))
        store.markPublished(second)
        store.markPublished(first)
        assertEquals(0L, database.pendingCount())
        assertTrue(store.findPending(10).isEmpty())
    }

    @Test
    fun nullableComponentsCoalesceAndUserMembershipAndChangeRemainSeparateKeys() {
        val activity = activityScope()
        val markAll =
            UnreadPublicationScope(
                "mark_all_batch",
                SERVER,
                recipientUserId = USER,
                membershipId = MEMBERSHIP,
            )
        val membership = markAll.copy(change = "membership")
        val scopes =
            listOf(
                activity,
                readScope(),
                readScope(UUID.randomUUID()),
                markAll,
                membership,
                markAll.copy(recipientUserId = UUID.randomUUID()),
            )
        scopes.forEach { scope -> repeat(2) { database.transaction { store.record(scope) } } }
        assertEquals(scopes.size.toLong(), database.pendingCount())
        assertEquals(scopes.toSet(), store.findPending(20).map { it.scope }.toSet())
        assertTrue(store.findPending(20).all { it.scopeRevision == 2L })
    }

    @Test
    fun pendingSelectionIsBoundedAndRetriesKeepTheSameIdentity() {
        repeat(4) { database.transaction { store.record(activityScope(UUID.randomUUID())) } }
        assertEquals(2, store.findPending(2).size)
        val before = store.findPending(10).associateBy { it.scope }
        assertEquals(before, store.findPending(10).associateBy { it.scope })
    }

    @Test
    fun saturationRejectsNewAndConfirmedToPendingTransitionsAtomicallyButAllowsPendingAdvance() {
        database.seedActivity()
        val resolved = database.transaction { store.record(activityScope()) }
        store.markPublished(resolved)
        database.fillPending()
        assertFailsWith<UnreadPublicationCapacityException> {
            database.transaction {
                database.jdbc.update(
                    "UPDATE channel_activity SET latest_message_sequence = 8 WHERE channel_id = ?",
                    CHANNEL,
                )
                store.record(activityScope())
            }
        }
        assertEquals(
            7L,
            database.jdbc.queryForObject(
                "SELECT latest_message_sequence FROM channel_activity WHERE channel_id = ?",
                Long::class.java,
                CHANNEL,
            ),
        )
        assertFailsWith<UnreadPublicationCapacityException> {
            database.transaction { store.record(activityScope(UUID.randomUUID())) }
        }
        val pending = store.findPending(1).single()
        val advanced = database.transaction { store.record(pending.scope) }
        assertEquals(pending.scopeRevision + 1, advanced.scopeRevision)
        assertEquals(100_000L, database.pendingCount())
    }

    @Test
    fun concurrentAdmissionsCannotExceedTheHardPendingLimit() {
        database.fillPending(99_999)
        val start = CountDownLatch(1)
        val ready = CountDownLatch(2)
        val executor = Executors.newFixedThreadPool(2)
        try {
            val futures =
                List(2) {
                    executor.submit<Boolean> {
                        ready.countDown()
                        check(start.await(5, TimeUnit.SECONDS))
                        try {
                            database.transaction { store.record(activityScope(UUID.randomUUID())) }
                            true
                        } catch (_: UnreadPublicationCapacityException) {
                            false
                        }
                    }
                }
            assertTrue(ready.await(5, TimeUnit.SECONDS))
            start.countDown()
            assertEquals(listOf(false, true), futures.map { it.get(15, TimeUnit.SECONDS) }.sorted())
            assertEquals(100_000L, database.pendingCount())
        } finally {
            start.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun retentionKeepsActiveAndPendingScopesAndRecreationChangesEpoch() {
        database.seedActivity()
        database.seedMembership()
        val active = database.transaction { store.record(activityScope()) }
        val retired = database.transaction { store.record(readScope()) }
        val pending = database.transaction {
            store.record(
                UnreadPublicationScope(
                    "membership",
                    SERVER,
                    recipientUserId = USER,
                    membershipId = MEMBERSHIP,
                )
            )
        }
        store.markPublished(active)
        store.markPublished(retired)
        database.jdbc.update(
            "UPDATE membership_read_scopes SET is_active = false, removed_at = now() - interval '25 hours'"
        )
        database.jdbc.update(
            "UPDATE unread_publication_outbox SET published_at = now() - interval '25 hours' WHERE published_revision = scope_revision"
        )
        assertEquals(1, store.purgeRetired(1))
        assertEquals(
            2L,
            database.jdbc.queryForObject(
                "SELECT count(*) FROM unread_publication_outbox",
                Long::class.java,
            ),
        )
        assertEquals(listOf(pending), store.findPending(10))
        val recreated = database.transaction { store.record(readScope()) }
        assertEquals(1L, recreated.scopeRevision)
        assertNotEquals(retired.scopeEpoch, recreated.scopeEpoch)
        assertNotEquals(retired.publicationId, recreated.publicationId)
    }

    @Test
    fun retentionDoesNotDeleteAResolvedRetiredScopeBeforeTwentyFourHours() {
        database.seedMembership()
        val publication = database.transaction { store.record(readScope()) }
        store.markPublished(publication)
        database.jdbc.update(
            "UPDATE membership_read_scopes SET is_active = false, removed_at = now()"
        )
        database.jdbc.update(
            "UPDATE unread_publication_outbox SET published_at = now() - interval '23 hours'"
        )
        assertEquals(0, store.purgeRetired(10))
    }

    companion object {
        private val database = UnreadPublicationDatabase()

        @BeforeAll @JvmStatic fun start() = database.start()

        @AfterAll @JvmStatic fun stop() = database.close()
    }
}
