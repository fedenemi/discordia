package org.discordia.notifications.messaging

import java.time.Duration
import kotlin.test.assertEquals
import org.discordia.notifications.application.PermanentServerDeletionException
import org.junit.jupiter.api.Test
import org.springframework.dao.TransientDataAccessResourceException

class ServerDeletionRetryPolicyTests {
    private val policy = ServerDeletionRetryPolicy()

    @Test
    fun retriesTransientFailureAtOneTwoAndFourSeconds() {
        assertEquals(
            listOf(Duration.ofSeconds(1), Duration.ofSeconds(2), Duration.ofSeconds(4)),
            policy.delaysFor(TransientDataAccessResourceException("database unavailable")),
        )
    }

    @Test
    fun doesNotRetryNestedPermanentFailure() {
        val failure =
            IllegalStateException(
                "wrapper",
                PermanentServerDeletionException("conflict", IllegalArgumentException()),
            )
        assertEquals(emptyList(), policy.delaysFor(failure))
    }
}
