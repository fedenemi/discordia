package org.discordia.notifications.application

import java.util.UUID
import org.discordia.notifications.contract.UnreadCheckpointEvent
import org.discordia.notifications.contract.UnreadCheckpointPayload

/**
 * Serial coordinator for durable unread publications and source checkpoints.
 *
 * A worker owns a PostgreSQL session advisory lock before it sends anything; the reserved
 * connection is checked around broker I/O and closed explicitly at shutdown. Changed scopes are
 * sent one at a time outside writer transactions, with retry deadlines kept in PostgreSQL. A
 * checkpoint is captured from one database snapshot and retained unchanged until its confirm, so a
 * true checkpoint cannot overtake work it claims to cover. Confirmation means broker routing only,
 * not socket delivery or completed client snapshots.
 */
class UnreadPublicationWorker(
    private val store: UnreadPublicationStore,
    private val publisher: UnreadPublicationPublisher,
    private val enabled: Boolean = true,
) : AutoCloseable {
    private var ownership: UnreadPublicationOwnership? = null
    private var publisherEpoch: UUID? = null
    private var heartbeatSeq = 0L
    private var pendingCheckpoint: PendingCheckpoint? = null
    private var checkpointDueAtNanos = 0L
    private var retentionDueAtNanos = 0L

    /** Performs at most one changed-scope publish and one due checkpoint attempt. */
    @Synchronized
    fun runOnce() {
        if (!enabled) return
        if (ownership != null && !hasOwnership()) return
        if (ownership == null && !acquireOwnership()) return
        if (!hasOwnership()) return

        retryPendingCheckpointIfDue()
        if (!hasOwnership()) return
        val permanentFailureObserved = publishOneDueChange()
        if (!hasOwnership()) return
        captureCheckpointIfDue(permanentFailureObserved)
        purgeRetiredIfDue()
    }

    /** Retries the existing checkpoint before considering a later checkpoint or changed event. */
    private fun retryPendingCheckpointIfDue() {
        val waiting = pendingCheckpoint ?: return
        if (System.nanoTime() >= waiting.retryAtNanos) publishCheckpoint(waiting)
    }

    /** Publishes at most one eligible scope and reports permanent serialization failures. */
    private fun publishOneDueChange(): Boolean {
        // A true checkpoint describes an empty outbox snapshot; later changes must follow it.
        if (pendingCheckpoint?.event?.payload?.caughtUp == true) return false
        val due = store.findDuePending(PUBLICATIONS_PER_SCAN).firstOrNull() ?: return false
        val result = publisher.publishChanged(due)
        if (!hasOwnership()) return false
        when (result) {
            UnreadPublishResult.CONFIRMED,
            UnreadPublishResult.NO_ROUTE -> store.markPublished(due)
            UnreadPublishResult.RETRYABLE_FAILURE -> store.noteRetry(due)
            UnreadPublishResult.PERMANENT_SERIALIZATION_FAILURE ->
                store.noteRetry(due, permanentSerializationFailure = true)
        }
        return result == UnreadPublishResult.PERMANENT_SERIALIZATION_FAILURE
    }

    /** Captures one checkpoint on schedule or promptly after permanent serialization failures. */
    private fun captureCheckpointIfDue(permanentFailureObserved: Boolean) {
        if (pendingCheckpoint != null) return
        val now = System.nanoTime()
        if (now < checkpointDueAtNanos && !permanentFailureObserved) return
        val snapshot = store.checkpointSnapshot(MAX_POISON_SCOPES_PER_CHECKPOINT)
        if (!hasOwnership()) return
        val checkpoint =
            UnreadCheckpointEvent(
                id = UUID.randomUUID(),
                type = CHECKPOINT_TYPE,
                occurredAt = snapshot.occurredAt,
                payload =
                    UnreadCheckpointPayload(
                        publisherEpoch = checkNotNull(publisherEpoch),
                        heartbeatSeq = Math.addExact(heartbeatSeq, 1L),
                        caughtUp = snapshot.caughtUp,
                        oldestPendingMs = snapshot.oldestPendingMs,
                    ),
            )
        publishCheckpoint(
            PendingCheckpoint(
                event = checkpoint,
                poisonPublications = snapshot.poisonPublications,
                retryAtNanos = now,
            )
        )
    }

    /** Purges one bounded page of retired resolved scopes at most once per minute. */
    private fun purgeRetiredIfDue() {
        if (System.nanoTime() < retentionDueAtNanos) return
        store.purgeRetired(RETENTION_PAGE_SIZE)
        retentionDueAtNanos = System.nanoTime() + RETENTION_INTERVAL_NANOS
    }

    /** Releases a reserved session lock so another process can take over. */
    @Synchronized
    override fun close() {
        releaseOwnership()
    }

    private fun acquireOwnership(): Boolean {
        val acquired = store.tryAcquirePublisherOwnership() ?: return false
        ownership = acquired
        publisherEpoch = UUID.randomUUID()
        heartbeatSeq = 0
        pendingCheckpoint = null
        checkpointDueAtNanos = System.nanoTime()
        retentionDueAtNanos = checkpointDueAtNanos
        return true
    }

    /** Verifies the lock connection before continuing a publisher epoch. */
    private fun hasOwnership(): Boolean {
        val current = ownership ?: return false
        if (current.isValid()) return true
        releaseOwnership()
        return false
    }

    /**
     * Confirms one captured checkpoint and then persists its poison coverage when it is false.
     * RabbitMQ may accept the event before PostgreSQL records terminal revisions, so its ID, epoch,
     * sequence, and snapshot remain pending until both steps finish.
     */
    private fun publishCheckpoint(checkpoint: PendingCheckpoint) {
        if (!hasOwnership()) return
        pendingCheckpoint = checkpoint
        val result =
            try {
                publisher.publishCheckpoint(checkpoint.event)
            } catch (failure: Exception) {
                deferCheckpointRetry(checkpoint)
                throw failure
            }
        if (!hasOwnership()) return
        if (result == UnreadPublishResult.CONFIRMED || result == UnreadPublishResult.NO_ROUTE) {
            try {
                if (
                    !checkpoint.event.payload.caughtUp && checkpoint.poisonPublications.isNotEmpty()
                ) {
                    store.markDeadLettered(
                        checkpoint.poisonPublications,
                        checkpoint.event.payload.heartbeatSeq,
                    )
                }
            } catch (failure: Exception) {
                deferCheckpointRetry(checkpoint)
                throw failure
            }
            heartbeatSeq = checkpoint.event.payload.heartbeatSeq
            pendingCheckpoint = null
            checkpointDueAtNanos = System.nanoTime() + CHECKPOINT_INTERVAL_NANOS
        } else {
            deferCheckpointRetry(checkpoint)
        }
    }

    /** Keeps the confirmed event identity and captured poison set while persistence is retried. */
    private fun deferCheckpointRetry(checkpoint: PendingCheckpoint) {
        val retryAt = System.nanoTime() + CHECKPOINT_INTERVAL_NANOS
        pendingCheckpoint = checkpoint.copy(retryAtNanos = retryAt)
        checkpointDueAtNanos = retryAt
    }

    private fun releaseOwnership() {
        ownership?.close()
        ownership = null
        publisherEpoch = null
        heartbeatSeq = 0
        pendingCheckpoint = null
        checkpointDueAtNanos = 0
        retentionDueAtNanos = 0
    }

    private data class PendingCheckpoint(
        val event: UnreadCheckpointEvent,
        val poisonPublications: List<PendingUnreadPublication>,
        val retryAtNanos: Long,
    )

    private companion object {
        const val CHECKPOINT_TYPE = "notifications.unread.checkpoint.v1"
        const val PUBLICATIONS_PER_SCAN = 1
        const val MAX_POISON_SCOPES_PER_CHECKPOINT = 100
        const val RETENTION_PAGE_SIZE = 100
        val CHECKPOINT_INTERVAL_NANOS = java.util.concurrent.TimeUnit.SECONDS.toNanos(2)
        val RETENTION_INTERVAL_NANOS = java.util.concurrent.TimeUnit.SECONDS.toNanos(60)
    }
}
