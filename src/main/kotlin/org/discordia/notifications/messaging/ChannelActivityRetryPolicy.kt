package org.discordia.notifications.messaging

import java.time.Duration
import org.discordia.notifications.application.PermanentChannelActivityException
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.core.retry.RetryPolicy

/** Defines bounded exponential retry behavior for channel-activity message processing. */
class ChannelActivityRetryPolicy {
    /**
     * Returns the retry delays applicable to [failure].
     *
     * @return no delays for a permanent failure; otherwise delays of one, two, and four seconds.
     */
    fun delaysFor(failure: Throwable): List<Duration> =
        if (failure.isPermanent()) emptyList() else RETRY_DELAYS

    /** Builds the equivalent Spring retry policy used by the Rabbit listener interceptor. */
    fun springRetryPolicy(): RetryPolicy =
        RetryPolicy.builder()
            .maxRetries(RETRY_DELAYS.size.toLong())
            .delay(RETRY_DELAYS.first())
            .multiplier(2.0)
            .maxDelay(RETRY_DELAYS.last())
            .predicate { failure -> delaysFor(failure).isNotEmpty() }
            .build()

    /** Returns whether this throwable or any cause explicitly forbids retrying. */
    private fun Throwable.isPermanent(): Boolean =
        generateSequence(this) { it.cause }
            .any {
                it is PermanentChannelActivityException ||
                    it is
                        org.discordia.notifications.application.MentionIdentityConflictException ||
                    it is AmqpRejectAndDontRequeueException
            }

    private companion object {
        /** Delays used between the three permitted retry attempts. */
        val RETRY_DELAYS =
            listOf(Duration.ofSeconds(1), Duration.ofSeconds(2), Duration.ofSeconds(4))
    }
}
