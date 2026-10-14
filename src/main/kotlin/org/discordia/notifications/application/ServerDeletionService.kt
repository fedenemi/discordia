package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import org.discordia.notifications.contract.ServerDeletedEvent
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

/** Stable data copied from the durable server-deletion row before broker publication. */
data class ServerDeletionAcknowledgement(
    val eventId: UUID,
    val sourceEventId: UUID,
    val serverId: UUID,
    val completedAt: Instant,
)

/** Keyset position for a server whose notification projections still need cleanup. */
data class PendingServerDeletion(val serverId: UUID, val requestedAt: Instant)

/** Persistence operations for the terminal server fence, bounded cleanup, and stable ack. */
interface ServerDeletionStore {
    /** Writes the terminal fence, or accepts an exact replay of the same source event. */
    fun recordFence(event: ServerDeletedEvent)

    /** Lists a bounded page of fenced servers that have not completed cleanup. */
    fun findPendingDeletions(after: PendingServerDeletion?, limit: Int): List<PendingServerDeletion>

    /** Advances one bounded cleanup transaction for the selected server. */
    fun cleanDeletedServer(serverId: UUID)

    /** Returns a bounded snapshot of completed acknowledgements awaiting publication. */
    fun findPendingAcknowledgements(limit: Int): List<ServerDeletionAcknowledgement>

    /** Moves an uncertain publication behind other pending acknowledgements. */
    fun notePendingAttempt(eventId: UUID)

    /** Marks a still-pending acknowledgement published after a routed broker confirm. */
    fun markPublished(eventId: UUID)
}

/** Application boundary called after strict server-deletion envelope validation. */
fun interface ServerDeletionHandler {
    fun handle(event: ServerDeletedEvent)
}

/** Scheduled work boundary for bounded purge and acknowledgement publication retries. */
interface ServerDeletionWorkHandler {
    fun cleanPendingServers()

    fun publishPendingAcknowledgements()
}

/** Broker adapter contract; `true` means RabbitMQ confirmed and routed the acknowledgement. */
fun interface ServerStateDeletedPublisher {
    fun publish(acknowledgement: ServerDeletionAcknowledgement): Boolean
}

/** Indicates a server is already fenced by a different deletion request. */
class ServerDeletionConflictException(message: String) : RuntimeException(message)

/** Permanent request failure that must be dead-lettered instead of retried. */
class PermanentServerDeletionException(message: String, cause: Throwable) :
    RuntimeException(message, cause)

/** Coordinates the durable terminal fence, purge, and stable acknowledgement outbox. */
@Service
@Profile("!migration")
class ServerDeletionService(
    private val store: ServerDeletionStore,
    private val publisher: ServerStateDeletedPublisher,
) : ServerDeletionHandler, ServerDeletionWorkHandler {
    /** This cursor controls scan fairness only; PostgreSQL retains all unfinished work. */
    private var cleanupCursor: PendingServerDeletion? = null

    /** Commits the terminal fence before the AMQP delivery can be acknowledged. */
    @Transactional
    override fun handle(event: ServerDeletedEvent) {
        try {
            store.recordFence(event)
        } catch (conflict: ServerDeletionConflictException) {
            throw PermanentServerDeletionException(
                "Server deletion conflicts with its durable terminal fence",
                conflict,
            )
        }
    }

    /** Advances bounded cleanup independently per server and wraps the keyset scan for retries. */
    override fun cleanPendingServers() {
        var pending = store.findPendingDeletions(cleanupCursor, MAX_CLEANUPS_PER_RUN)
        if (pending.isEmpty() && cleanupCursor != null) {
            cleanupCursor = null
            pending = store.findPendingDeletions(null, MAX_CLEANUPS_PER_RUN)
        }
        pending.forEach { deletion ->
            cleanupCursor = deletion
            try {
                store.cleanDeletedServer(deletion.serverId)
            } catch (failure: Exception) {
                logger.warn(
                    "Server deletion cleanup remains pending for {}",
                    deletion.serverId,
                    failure,
                )
            }
        }
    }

    /** Publishes outside transactions and persists only confirmed, routed success. */
    override fun publishPendingAcknowledgements() {
        store.findPendingAcknowledgements(MAX_ACKNOWLEDGEMENTS_PER_RUN).forEach { acknowledgement ->
            if (publisher.publish(acknowledgement)) {
                store.markPublished(acknowledgement.eventId)
            } else {
                store.notePendingAttempt(acknowledgement.eventId)
            }
        }
    }

    private companion object {
        const val MAX_CLEANUPS_PER_RUN = 10
        const val MAX_ACKNOWLEDGEMENTS_PER_RUN = 10
        val logger = org.slf4j.LoggerFactory.getLogger(ServerDeletionService::class.java)
    }
}
