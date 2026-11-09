package org.discordia.notifications.messaging

import org.discordia.notifications.application.UnreadPublicationCapacityException
import org.springframework.amqp.ImmediateRequeueAmqpException
import org.springframework.amqp.core.Message
import org.springframework.amqp.rabbit.retry.MessageRecoverer
import org.springframework.amqp.rabbit.retry.RejectAndDontRequeueRecoverer

/**
 * Preserves valid intake when the outbox is full or mention source projections are delayed.
 *
 * Listener retries remain bounded at their existing one/two/four-second schedule. Once those
 * attempts expire, capacity or source projection lag is still recoverable, so immediate requeue
 * retains the source delivery for a later pass; malformed payloads and permanent identity conflicts
 * keep the existing DLQ path.
 */
class UnreadCapacityRequeueRecoverer : MessageRecoverer {
    private val permanentRecoverer = RejectAndDontRequeueRecoverer()

    override fun recover(message: Message, cause: Throwable) {
        if (cause.causedByRecoverableAdmission()) {
            throw ImmediateRequeueAmqpException(
                "Projection intake is temporarily unavailable",
                cause,
            )
        }
        permanentRecoverer.recover(message, cause)
    }

    private fun Throwable.causedByRecoverableAdmission(): Boolean =
        generateSequence(this) { it.cause }
            .any {
                it is UnreadPublicationCapacityException ||
                    it is org.discordia.notifications.application.MentionProjectionLagException
            }
}
