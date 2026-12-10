package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.ServerDeletedEvent
import org.discordia.notifications.contract.ServerDeletedPayload
import org.junit.jupiter.api.Test

class ServerDeletionServiceTests {
    @Test
    fun persistsTheCanonicalFenceAndClassifiesAConflictAsPermanent() {
        val store = RecordingStore()
        val service = ServerDeletionService(store, ServerStateDeletedPublisher { true })
        service.handle(EVENT)
        assertEquals(listOf(EVENT), store.events)

        val conflict = ServerDeletionConflictException("conflict")
        store.recordFailure = conflict
        val thrown = assertFailsWith<PermanentServerDeletionException> { service.handle(EVENT) }
        assertSame(conflict, thrown.cause)
    }

    @Test
    fun oneCleanupFailureDoesNotBlockAnotherServer() {
        val first = PendingServerDeletion(UUID.randomUUID(), TIME)
        val second = PendingServerDeletion(UUID.randomUUID(), TIME.plusSeconds(1))
        val store = RecordingStore(pendingDeletions = listOf(first, second))
        store.cleanupFailure = first.serverId

        ServerDeletionService(store, ServerStateDeletedPublisher { true }).cleanPendingServers()

        assertEquals(listOf(first.serverId, second.serverId), store.cleanedServers)
    }

    @Test
    fun recordsOnlyConfirmedRoutedAcknowledgementsAsPublished() {
        val first = acknowledgement()
        val second = acknowledgement()
        val store = RecordingStore(pendingAcknowledgements = listOf(first, second))
        val service =
            ServerDeletionService(
                store,
                ServerStateDeletedPublisher { acknowledgement -> acknowledgement == first },
            )

        service.publishPendingAcknowledgements()

        assertEquals(listOf(first.eventId), store.published)
        assertEquals(listOf(second.eventId), store.retried)
    }

    private fun acknowledgement() =
        ServerDeletionAcknowledgement(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), TIME)

    private class RecordingStore(
        private val pendingDeletions: List<PendingServerDeletion> = emptyList(),
        private val pendingAcknowledgements: List<ServerDeletionAcknowledgement> = emptyList(),
    ) : ServerDeletionStore {
        val events = mutableListOf<ServerDeletedEvent>()
        val cleanedServers = mutableListOf<UUID>()
        val published = mutableListOf<UUID>()
        val retried = mutableListOf<UUID>()
        var recordFailure: RuntimeException? = null
        var cleanupFailure: UUID? = null

        override fun recordFence(event: ServerDeletedEvent) {
            recordFailure?.let { throw it }
            events += event
        }

        override fun findPendingDeletions(
            after: PendingServerDeletion?,
            limit: Int,
        ): List<PendingServerDeletion> = pendingDeletions.filter { after == null || it != after }

        override fun cleanDeletedServer(serverId: UUID) {
            cleanedServers += serverId
            if (serverId == cleanupFailure) error("synthetic cleanup failure")
        }

        override fun findPendingAcknowledgements(limit: Int): List<ServerDeletionAcknowledgement> =
            pendingAcknowledgements

        override fun notePendingAttempt(eventId: UUID) {
            retried += eventId
        }

        override fun markPublished(eventId: UUID) {
            published += eventId
        }
    }

    companion object {
        private val TIME = Instant.parse("2025-01-02T03:04:05Z")
        private val EVENT =
            ServerDeletedEvent(
                UUID.randomUUID(),
                EventTypes.SERVER_DELETED,
                TIME,
                ServerDeletedPayload(UUID.randomUUID(), 9, UUID.randomUUID(), TIME),
            )
    }
}
