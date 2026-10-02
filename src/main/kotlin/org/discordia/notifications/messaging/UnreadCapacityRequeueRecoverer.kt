package org.discordia.notifications.messaging

import org.discordia.notifications.application.UnreadPublicationCapacityException
import org.springframework.amqp.ImmediateRequeueAmqpException
import org.springframework.amqp.core.Message
import org.springframework.amqp.rabbit.retry.MessageRecoverer
import org.springframework.amqp.rabbit.retry.RejectAndDontRequeueRecoverer

/**
 * Preserves valid intake when the metadata-only outbox is at capacity.
 *
 * Listener retries remain bounded at their existing one/two/four-second schedule. Once those
 * attempts expire, capacity is still recoverable, so immediate requeue retains the source delivery
 * for a later pass; malformed payloads and permanent identity conflicts keep the existing DLQ path.
 */
class UnreadCapacityRequeueRecoverer : MessageRecoverer {
    private val permanentRecoverer = RejectAndDontRequeueRecoverer()

    override fun recover(message: Message, cause: Throwable) {
        if (cause.causedByUnreadCapacity()) {
            throw ImmediateRequeueAmqpException(
                "Unread publication capacity is temporarily full",
                cause,
            )
        }
        permanentRecoverer.recover(message, cause)
    }

    private fun Throwable.causedByUnreadCapacity(): Boolean =
        generateSequence(this) { it.cause }.any { it is UnreadPublicationCapacityException }
}
