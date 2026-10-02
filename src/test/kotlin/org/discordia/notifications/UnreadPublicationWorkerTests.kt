package org.discordia.notifications

import java.time.Duration
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertSame
import kotlin.test.assertTrue
import org.discordia.notifications.application.PendingUnreadPublication
import org.discordia.notifications.application.UnreadPublicationPublisher
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.application.UnreadPublicationWorker
import org.discordia.notifications.application.UnreadPublishResult
import org.discordia.notifications.contract.UnreadCheckpointEvent
import org.discordia.notifications.persistence.PostgresUnreadPublicationStore
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.dao.DataAccessResourceFailureException

/** Real durable metadata/ownership; broker outcomes are controlled at the existing I/O boundary. */
@Timeout(30)
class UnreadPublicationWorkerTests {
    private val store
        get() = PostgresUnreadPublicationStore(database.namedJdbc)

    private val owners = mutableListOf<UnreadPublicationWorker>()
    private lateinit var publisher: RecordingUnreadPublisher

    @BeforeEach
    fun reset() {
        database.clear()
        publisher = RecordingUnreadPublisher()
    }

    @AfterEach
    fun closeOwners() {
        owners.forEach { it.close() }
        owners.clear()
    }

    private fun worker(enabled: Boolean = true, adapter: RecordingUnreadPublisher = publisher) =
        UnreadPublicationWorker(store, adapter, enabled).also { owners.add(it) }

    @Test
    fun confirmedAndNoRouteOutcomesResolvePendingWorkButUncertaintyDoesNot() {
        listOf(
                UnreadPublishResult.CONFIRMED,
                UnreadPublishResult.NO_ROUTE,
                UnreadPublishResult.RETRYABLE_FAILURE,
            )
            .forEach { result ->
                database.clear()
                val publication = database.transaction { store.record(activityScope()) }
                publisher.changedResult = { result }
                worker().use { it.runOnce() }
                assertEquals(
                    if (result == UnreadPublishResult.RETRYABLE_FAILURE) 1L else 0L,
                    database.pendingCount(),
                )
                assertEquals(publication, publisher.changes.last())
            }
    }

    @Test
    fun brokerRetriesPersistTheirDelayAndStableIdAcrossAllBackoffSteps() {
        val initial = database.transaction { store.record(activityScope()) }
        publisher.changedResult = { UnreadPublishResult.RETRYABLE_FAILURE }
        val owner = worker()
        listOf(250L, 1000L, 4000L, 16000L, 30000L, 30000L).forEachIndexed { index, nominal ->
            database.dueNow()
            val before =
                database.jdbc
                    .queryForObject("SELECT clock_timestamp()", java.sql.Timestamp::class.java)!!
                    .toInstant()
            owner.runOnce()
            val row =
                database.jdbc.queryForMap(
                    "SELECT attempt_count, next_attempt_at, pending_since FROM unread_publication_outbox"
                )
            assertEquals(index + 1, (row["attempt_count"] as Number).toInt())
            val due = (row["next_attempt_at"] as java.sql.Timestamp).toInstant()
            val after =
                database.jdbc
                    .queryForObject("SELECT clock_timestamp()", java.sql.Timestamp::class.java)!!
                    .toInstant()
            val delay = Duration.between(before, due).toMillis()
            assertTrue(delay >= (nominal * 0.8).toLong(), "attempt ${index + 1}: $delay ms")
            assertTrue(
                Duration.between(after, due).toMillis() <= minOf((nominal * 1.2).toLong(), 30000L),
                "attempt ${index + 1}: $delay ms",
            )
            assertEquals(initial, publisher.changes.last())
        }
        assertEquals(1L, database.pendingCount())
        owner.close()
        val count = publisher.changes.size
        val restarted = worker()
        restarted.runOnce()
        assertEquals(
            count,
            publisher.changes.size,
            "restart must not ignore durable retry deadline",
        )
        database.dueNow()
        restarted.runOnce()
        assertEquals(initial, publisher.changes.last())
    }

    @Test
    fun failedScopeDoesNotPreventAnotherScopeOrFalseCheckpointFromProgressing() {
        val failed = database.transaction { store.record(activityScope()) }
        val healthy = database.transaction { store.record(activityScope(UUID.randomUUID())) }
        database.jdbc.update(
            "UPDATE unread_publication_outbox SET pending_since = now() - interval '70 seconds'"
        )
        publisher.changedResult = {
            if (it.scope == failed.scope) UnreadPublishResult.RETRYABLE_FAILURE
            else UnreadPublishResult.CONFIRMED
        }
        val owner = worker()
        owner.runOnce()
        awaitUnread("false source checkpoint") {
            owner.runOnce()
            publisher.checkpoints.any { !it.payload.caughtUp }
        }
        assertTrue(publisher.changes.any { it.publicationId == healthy.publicationId })
        assertEquals(
            listOf(failed),
            store.findPending(10).ifEmpty {
                database.dueNow()
                store.findPending(10)
            },
        )
        assertEquals(60_000L, publisher.checkpoints.last().payload.oldestPendingMs)
        publisher.changedResult = { UnreadPublishResult.CONFIRMED }
        database.dueNow()
        owner.runOnce()
        awaitUnread("caught-up checkpoint after backlog drains") {
            owner.runOnce()
            publisher.checkpoints.lastOrNull()?.payload?.caughtUp == true
        }
        assertEquals(0L, publisher.checkpoints.last().payload.oldestPendingMs)
    }

    @Test
    fun checkpointRetryKeepsIdEpochSequenceAndDatabaseSnapshot() {
        var accepted = false
        publisher.checkpointResult = {
            if (accepted) UnreadPublishResult.CONFIRMED else UnreadPublishResult.RETRYABLE_FAILURE
        }
        val owner = worker()
        awaitUnread("first checkpoint attempt") {
            owner.runOnce()
            publisher.checkpoints.isNotEmpty()
        }
        val first = publisher.checkpoints.first()
        database.transaction { store.record(activityScope()) }
        accepted = true
        awaitUnread("retry of the same checkpoint") {
            owner.runOnce()
            publisher.checkpoints.size >= 2
        }
        assertEquals(first, publisher.checkpoints[1])
        assertEquals(1L, first.payload.heartbeatSeq)
        assertEquals("notifications.unread.checkpoint.v1", first.type)
    }

    @Test
    fun twoPoisonScopesNeedConfirmedFalseCoverageBeforeTerminalMetadataAndTrueCheckpoint() {
        val first = database.transaction { store.record(activityScope()) }
        publisher.changedResult = { UnreadPublishResult.PERMANENT_SERIALIZATION_FAILURE }
        publisher.checkpointResult = {
            if (it.payload.caughtUp) UnreadPublishResult.CONFIRMED
            else UnreadPublishResult.RETRYABLE_FAILURE
        }
        val owner = worker()
        repeat(5) {
            database.dueNow()
            owner.runOnce()
        }
        assertEquals(0L, deadLetters())
        val second = database.transaction { store.record(activityScope(UUID.randomUUID())) }
        repeat(5) {
            database.dueNow()
            owner.runOnce()
        }
        assertEquals(0L, deadLetters(), "unconfirmed false checkpoint cannot cover either revision")
        assertFalse(publisher.checkpoints.any { it.payload.caughtUp })
        publisher.checkpointResult = { UnreadPublishResult.CONFIRMED }
        awaitUnread("both durable poison revisions covered") {
            database.dueNow()
            owner.runOnce()
            deadLetters() == 2L
        }
        val rows =
            database.jdbc.queryForList(
                "SELECT scope_revision, published_revision, dead_lettered_revision, dead_letter_checkpoint_seq FROM unread_publication_outbox"
            )
        rows.forEach { row ->
            assertEquals(0L, (row["published_revision"] as Number).toLong())
            assertEquals(
                (row["scope_revision"] as Number).toLong(),
                (row["dead_lettered_revision"] as Number).toLong(),
            )
            val sequence = (row["dead_letter_checkpoint_seq"] as Number).toLong()
            assertTrue(
                publisher.checkpoints.any {
                    it.payload.heartbeatSeq == sequence && !it.payload.caughtUp
                }
            )
        }
        awaitUnread("true checkpoint closes the false interval") {
            owner.runOnce()
            publisher.checkpoints.lastOrNull()?.payload?.caughtUp == true
        }
        owner.close()
        val before = publisher.changes.size
        val restarted = worker()
        restarted.runOnce()
        assertEquals(before, publisher.changes.size)
        assertEquals(2L, deadLetters())
        database.transaction { store.record(first.scope) }
        publisher.changedResult = { UnreadPublishResult.CONFIRMED }
        restarted.runOnce()
        assertTrue(publisher.changes.any { it.scope == first.scope && it.scopeRevision == 2L })
        assertEquals(0L, database.pendingCount())
        assertTrue(publisher.changes.any { it.scope == second.scope })
    }

    @Test
    fun confirmedFalseCheckpointSurvivesTerminalPersistenceFailureWithTheSameIdentityAndSnapshot() {
        val durableStore = store
        val publication = database.transaction { durableStore.record(activityScope()) }
        repeat(5) { durableStore.noteRetry(publication, permanentSerializationFailure = true) }
        database.jdbc.update(
            "UPDATE unread_publication_outbox SET pending_since = now() - interval '70 seconds'"
        )
        var terminalPersisted = false
        val injectedFailure =
            DataAccessResourceFailureException("Injected terminal persistence failure")
        val terminalAttempts = mutableListOf<Pair<List<PendingUnreadPublication>, Long>>()
        val failingStore =
            object : UnreadPublicationStore by durableStore {
                override fun markDeadLettered(
                    publications: List<PendingUnreadPublication>,
                    checkpointSeq: Long,
                ) {
                    assertFalse(publisher.checkpoints.last().payload.caughtUp)
                    terminalAttempts.add(publications.toList() to checkpointSeq)
                    if (terminalAttempts.size == 1) {
                        throw injectedFailure
                    }
                    durableStore.markDeadLettered(publications, checkpointSeq)
                    terminalPersisted = true
                }
            }
        publisher.checkpointResult = {
            if (it.payload.caughtUp)
                assertTrue(terminalPersisted, "true checkpoint must wait for terminal persistence")
            UnreadPublishResult.CONFIRMED
        }
        val owner = UnreadPublicationWorker(failingStore, publisher).also { owners.add(it) }

        // Permit coordinator error handling while catching only our injected persistence failure.
        try {
            owner.runOnce()
        } catch (failure: DataAccessResourceFailureException) {
            assertSame(injectedFailure, failure)
        }
        val first = publisher.checkpoints.single()
        assertFalse(first.payload.caughtUp)
        assertEquals(60_000L, first.payload.oldestPendingMs)
        assertEquals(1L, first.payload.heartbeatSeq)
        assertEquals(0L, deadLetters())
        assertEquals(1L, database.pendingCount())
        assertEquals(listOf(publication) to first.payload.heartbeatSeq, terminalAttempts.single())

        // A fresh database snapshot would differ; retry must retain the already confirmed one.
        database.jdbc.update(
            "UPDATE unread_publication_outbox SET pending_since = clock_timestamp()"
        )
        owner.runOnce()
        awaitUnread("terminal persistence retry") {
            owner.runOnce()
            terminalPersisted
        }
        val falseAttempts = publisher.checkpoints.filter { !it.payload.caughtUp }
        assertTrue(falseAttempts.size >= 2)
        falseAttempts.forEach {
            assertEquals(
                first,
                it,
                "checkpoint ID, epoch, sequence, timestamp and snapshot must be stable",
            )
        }
        assertEquals(listOf(terminalAttempts.first(), terminalAttempts.first()), terminalAttempts)
        assertEquals(1L, deadLetters())
        assertEquals(0L, database.pendingCount())
        val terminal =
            database.jdbc.queryForMap(
                "SELECT dead_lettered_revision, dead_letter_checkpoint_seq, next_attempt_at FROM unread_publication_outbox"
            )
        assertEquals(
            publication.scopeRevision,
            (terminal["dead_lettered_revision"] as Number).toLong(),
        )
        assertEquals(
            first.payload.heartbeatSeq,
            (terminal["dead_letter_checkpoint_seq"] as Number).toLong(),
        )
        assertEquals(null, terminal["next_attempt_at"])

        awaitUnread("true checkpoint after terminal persistence") {
            owner.runOnce()
            publisher.checkpoints.last().payload.caughtUp
        }
        val caughtUp = publisher.checkpoints.last()
        assertEquals(first.payload.publisherEpoch, caughtUp.payload.publisherEpoch)
        assertEquals(first.payload.heartbeatSeq + 1, caughtUp.payload.heartbeatSeq)
        assertEquals(0L, caughtUp.payload.oldestPendingMs)
        assertNotEquals(first.id, caughtUp.id)
    }

    @Test
    fun twoCandidatesHaveOneOwnerAndCloseAllowsTakeoverWithANewEpoch() {
        database.transaction { store.record(activityScope()) }
        val other = RecordingUnreadPublisher()
        val first = worker()
        val second = worker(adapter = other)
        val executor = Executors.newFixedThreadPool(2)
        try {
            val scans =
                listOf(executor.submit { first.runOnce() }, executor.submit { second.runOnce() })
            scans.forEach { it.get(5, TimeUnit.SECONDS) }
            assertEquals(1, publisher.changes.size + other.changes.size)
            val active = if (publisher.changes.isNotEmpty()) first else second
            val standby = if (active === first) second else first
            val activeAdapter = if (active === first) publisher else other
            val standbyAdapter = if (active === first) other else publisher
            awaitUnread("owner checkpoint") {
                active.runOnce()
                activeAdapter.checkpoints.isNotEmpty()
            }
            val epoch = activeAdapter.checkpoints.last().payload.publisherEpoch
            active.close()
            awaitUnread("standby takeover") {
                standby.runOnce()
                standbyAdapter.checkpoints.isNotEmpty()
            }
            assertNotEquals(epoch, standbyAdapter.checkpoints.last().payload.publisherEpoch)
            assertEquals(1L, standbyAdapter.checkpoints.first().payload.heartbeatSeq)
        } finally {
            executor.shutdownNow()
        }
    }

    @Test
    fun lossOfReservedOwnershipConnectionStopsOldEpochAndAllowsNewOwner() {
        val owner = worker()
        awaitUnread("ownership checkpoint") {
            owner.runOnce()
            publisher.checkpoints.isNotEmpty()
        }
        val oldEpoch = publisher.checkpoints.last().payload.publisherEpoch
        val pid =
            database.jdbc.queryForObject(
                "SELECT DISTINCT pid FROM pg_locks WHERE locktype = 'advisory' AND granted",
                Int::class.java,
            )!!
        assertTrue(
            database.jdbc.queryForObject(
                "SELECT pg_terminate_backend(?)",
                Boolean::class.java,
                pid,
            )!!
        )
        val checkpointCount = publisher.checkpoints.size
        database.transaction { store.record(activityScope()) }
        owner.runOnce()
        assertTrue(
            publisher.checkpoints.drop(checkpointCount).none {
                it.payload.publisherEpoch == oldEpoch
            }
        )
        owner.close()
        val next = worker()
        awaitUnread("new owner after lost connection") {
            next.runOnce()
            publisher.checkpoints.last().payload.publisherEpoch != oldEpoch
        }
        assertEquals(0L, database.pendingCount())
    }

    @Test
    fun disabledGateNeitherPublishesNorAcquiresOwnershipAndPreservesPendingState() {
        val publication = database.transaction { store.record(activityScope()) }
        worker(enabled = false).runOnce()
        assertTrue(publisher.changes.isEmpty())
        assertTrue(publisher.checkpoints.isEmpty())
        assertEquals(listOf(publication), store.findPending(10))
        assertEquals(
            0L,
            database.jdbc.queryForObject(
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted",
                Long::class.java,
            ),
        )
    }

    private fun deadLetters(): Long =
        database.jdbc.queryForObject(
            "SELECT count(*) FROM unread_publication_outbox WHERE dead_lettered_revision IS NOT NULL",
            Long::class.java,
        )!!

    companion object {
        private val database = UnreadPublicationDatabase()

        @BeforeAll @JvmStatic fun start() = database.start()

        @AfterAll @JvmStatic fun stop() = database.close()
    }
}

internal class RecordingUnreadPublisher : UnreadPublicationPublisher {
    val changes = CopyOnWriteArrayList<PendingUnreadPublication>()
    val checkpoints = CopyOnWriteArrayList<UnreadCheckpointEvent>()
    var changedResult: (PendingUnreadPublication) -> UnreadPublishResult = {
        UnreadPublishResult.CONFIRMED
    }
    var checkpointResult: (UnreadCheckpointEvent) -> UnreadPublishResult = {
        UnreadPublishResult.CONFIRMED
    }

    override fun publishChanged(publication: PendingUnreadPublication): UnreadPublishResult {
        changes.add(publication)
        return changedResult(publication)
    }

    override fun publishCheckpoint(checkpoint: UnreadCheckpointEvent): UnreadPublishResult {
        checkpoints.add(checkpoint)
        return checkpointResult(checkpoint)
    }
}
