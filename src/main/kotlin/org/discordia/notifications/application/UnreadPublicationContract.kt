package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import org.discordia.notifications.contract.UnreadCheckpointEvent

/** Logical coalescing key; null components mean absent wire fields, never wildcard recipients. */
data class UnreadPublicationScope(
    val change: String,
    val serverId: UUID,
    val channelId: UUID? = null,
    val recipientUserId: UUID? = null,
    val membershipId: UUID? = null,
)

/** A captured revision. Confirming it must not clear a later revision of the same scope. */
data class PendingUnreadPublication(
    val scope: UnreadPublicationScope,
    val scopeEpoch: UUID,
    val scopeRevision: Long,
    val publicationId: UUID,
    val occurredAt: Instant,
)

/** Persistence boundary needed by writers and the unread coordinator; no database API leaks out. */
interface UnreadPublicationStore {
    fun record(scope: UnreadPublicationScope): PendingUnreadPublication

    fun findPending(limit: Int): List<PendingUnreadPublication>

    /** Selects only retryable rows whose PostgreSQL retry deadline has elapsed. */
    fun findDuePending(limit: Int): List<PendingUnreadPublication>

    fun markPublished(publication: PendingUnreadPublication)

    /** Persists the contract backoff using PostgreSQL time and durable attempt metadata. */
    fun noteRetry(
        publication: PendingUnreadPublication,
        permanentSerializationFailure: Boolean = false,
    )

    /** Captures recovery state and terminal candidates from one PostgreSQL statement snapshot. */
    fun checkpointSnapshot(poisonLimit: Int): UnreadCheckpointSnapshot

    /** Covers a poison revision only after the corresponding false checkpoint was confirmed. */
    fun markDeadLettered(publications: List<PendingUnreadPublication>, checkpointSeq: Long)

    fun purgeRetired(limit: Int): Int

    /** Reserves a PostgreSQL session lock for one publisher until the handle is closed. */
    fun tryAcquirePublisherOwnership(): UnreadPublicationOwnership?
}

/** PostgreSQL snapshot used to construct one stable source checkpoint retry. */
data class UnreadCheckpointSnapshot(
    val occurredAt: Instant,
    val caughtUp: Boolean,
    val oldestPendingMs: Long,
    val poisonPublications: List<PendingUnreadPublication>,
)

/** Session-lock lifetime; losing its connection ends publisher ownership immediately. */
interface UnreadPublicationOwnership : AutoCloseable {
    fun isValid(): Boolean

    override fun close()
}

/** Broker acceptance does not prove delivery to a socket or completion of snapshot recovery. */
enum class UnreadPublishResult {
    CONFIRMED,
    NO_ROUTE,
    RETRYABLE_FAILURE,
    PERMANENT_SERIALIZATION_FAILURE,
}

/**
 * Existing RabbitMQ boundary for unread publication. Serialization is performed by its adapter, so
 * an invalid durable revision can be classified separately from uncertain broker acceptance.
 */
interface UnreadPublicationPublisher {
    fun publishChanged(publication: PendingUnreadPublication): UnreadPublishResult

    fun publishCheckpoint(checkpoint: UnreadCheckpointEvent): UnreadPublishResult
}

/** Recoverable admission failure; writers must roll back and AMQP deliveries remain retryable. */
class UnreadPublicationCapacityException(message: String) : RuntimeException(message)
