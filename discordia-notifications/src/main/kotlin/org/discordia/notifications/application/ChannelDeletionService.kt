package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import org.discordia.notifications.contract.ChannelDeletedEvent
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

/** Stable data copied from the durable acknowledgement row before broker publication. */
data class ChannelDeletionAcknowledgement(
    val eventId: UUID,
    val sourceEventId: UUID,
    val serverId: UUID,
    val channelId: UUID,
    val completedAt: Instant,
)

/** Keyset position for a fenced channel that still needs cleanup. */
data class PendingChannelDeletion(val channelId: UUID, val deletedAt: Instant)

/** Persistence operations that keep the deletion fence and cleanup acknowledgement atomic. */
interface ChannelDeletionStore {
    /** Writes the terminal channel fence, or accepts the same source event as an exact replay. */
    fun recordFence(eventId: UUID, serverId: UUID, channelId: UUID, requestedAt: Instant)

    /** Lists a bounded page of fenced channels in stable deletion order. */
    fun findPendingDeletions(
        after: PendingChannelDeletion?,
        limit: Int,
    ): List<PendingChannelDeletion>

    /** Cleans one bounded batch for the selected channel, if it still needs work. */
    fun cleanDeletedChannel(channelId: UUID)

    /** Returns a bounded snapshot of pending acknowledgements for at-least-once publication. */
    fun findPendingAcknowledgements(limit: Int): List<ChannelDeletionAcknowledgement>

    /** Moves a retryable attempt to the back of the pending scan without changing its status. */
    fun notePendingAttempt(eventId: UUID)

    /** Marks a still-pending acknowledgement published after a broker confirm and route succeed. */
    fun markPublished(eventId: UUID)
}

/** Application boundary called after the deletion envelope passes strict transport validation. */
fun interface ChannelDeletionHandler {
    /** Persists the terminal fence before the listener can acknowledge the RabbitMQ delivery. */
    fun handle(event: ChannelDeletedEvent)
}

/** Scheduled work boundary for bounded cleanup and acknowledgement publication retries. */
interface ChannelDeletionWorkHandler {
    /** Visits a bounded set of fenced channels without one failure blocking the others. */
    fun cleanPendingChannels()

    /**
     * Publishes pending acknowledgements without holding a database transaction over broker I/O.
     */
    fun publishPendingAcknowledgements()
}

/** Broker adapter contract; `true` means confirmed by RabbitMQ and not returned as unroutable. */
fun interface ChannelStateDeletedPublisher {
    fun publish(acknowledgement: ChannelDeletionAcknowledgement): Boolean
}

/** Indicates an existing channel is owned by another server or fenced by another event. */
class ChannelDeletionConflictException(message: String) : RuntimeException(message)

/** Permanent deletion-request failure that must be dead-lettered instead of retried. */
class PermanentChannelDeletionException(message: String, cause: Throwable) :
    RuntimeException(message, cause)

/**
 * Applies deletion requests and coordinates durable cleanup with stable acknowledgement retries.
 */
@Service
@Profile("!migration")
class ChannelDeletionService(
    private val store: ChannelDeletionStore,
    private val publisher: ChannelStateDeletedPublisher,
) : ChannelDeletionHandler, ChannelDeletionWorkHandler {
    /** This cursor controls scan fairness only; PostgreSQL retains all unfinished work. */
    private var cleanupCursor: PendingChannelDeletion? = null

    /** Commits the terminal fence before the AMQP listener returns and acknowledges the request. */
    @Transactional
    override fun handle(event: ChannelDeletedEvent) {
        val payload = event.payload
        try {
            store.recordFence(event.id, payload.serverId, payload.channelId, payload.requestedAt)
        } catch (conflict: ChannelDeletionConflictException) {
            throw PermanentChannelDeletionException(
                "Channel deletion conflicts with its stored owner or deletion event",
                conflict,
            )
        }
    }

    /**
     * Advances the scan even when one channel fails, then wraps to retry earlier tombstones. Each
     * channel is cleaned in its own transaction, so a failure cannot roll back other work.
     */
    override fun cleanPendingChannels() {
        var pending = store.findPendingDeletions(cleanupCursor, MAX_CLEANUPS_PER_RUN)
        if (pending.isEmpty() && cleanupCursor != null) {
            cleanupCursor = null
            pending = store.findPendingDeletions(null, MAX_CLEANUPS_PER_RUN)
        }
        pending.forEach { deletion ->
            cleanupCursor = deletion
            try {
                store.cleanDeletedChannel(deletion.channelId)
            } catch (failure: Exception) {
                logger.warn(
                    "Channel deletion cleanup remains pending for {}",
                    deletion.channelId,
                    failure,
                )
            }
        }
    }

    /**
     * Publishes outside transactions, then records success so an uncertain send stays retryable.
     */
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
        /** Limits both scanned channels and cleanup transactions in each scheduler pass. */
        const val MAX_CLEANUPS_PER_RUN = 10

        /** Caps broker confirms per scheduler pass, each of which has its own short deadline. */
        const val MAX_ACKNOWLEDGEMENTS_PER_RUN = 10

        val logger = org.slf4j.LoggerFactory.getLogger(ChannelDeletionService::class.java)
    }
}
