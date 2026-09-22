package org.discordia.notifications.messaging

import java.time.Duration
import org.discordia.notifications.application.PermanentChannelDeletionException
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.core.retry.RetryPolicy

/** Applies the existing three-attempt exponential retry schedule to channel-deletion intake. */
class ChannelDeletionRetryPolicy {
    /** Returns no delays for malformed or conflicting deliveries, otherwise the shared schedule. */
    fun delaysFor(failure: Throwable): List<Duration> =
        if (failure.isPermanent()) emptyList() else RETRY_DELAYS

    /** Builds the retry policy used by the deletion listener container. */
    fun springRetryPolicy(): RetryPolicy =
        RetryPolicy.builder()
            .maxRetries(RETRY_DELAYS.size.toLong())
            .delay(RETRY_DELAYS.first())
            .multiplier(2.0)
            .maxDelay(RETRY_DELAYS.last())
            .predicate { failure -> delaysFor(failure).isNotEmpty() }
            .build()

    /** Returns whether this failure or one of its causes must be sent directly to the DLQ. */
    private fun Throwable.isPermanent(): Boolean =
        generateSequence(this) { it.cause }
            .any {
                it is PermanentChannelDeletionException || it is AmqpRejectAndDontRequeueException
            }

    private companion object {
        /** One, two, and four-second pauses match the other durable event consumers. */
        private val RETRY_DELAYS =
            listOf(Duration.ofSeconds(1), Duration.ofSeconds(2), Duration.ofSeconds(4))
    }
}
