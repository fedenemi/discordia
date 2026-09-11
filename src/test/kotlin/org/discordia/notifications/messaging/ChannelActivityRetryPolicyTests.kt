package org.discordia.notifications.messaging

import java.time.Duration
import kotlin.test.assertEquals
import org.discordia.notifications.application.PermanentChannelActivityException
import org.junit.jupiter.api.Test
import org.springframework.dao.TransientDataAccessResourceException

class ChannelActivityRetryPolicyTests {

    private val policy = ChannelActivityRetryPolicy()

    @Test
    fun retriesTransientFailureThreeTimesAtOneTwoAndFourSeconds() {
        val delays = policy.delaysFor(TransientDataAccessResourceException("database unavailable"))

        assertEquals(
            listOf(Duration.ofSeconds(1), Duration.ofSeconds(2), Duration.ofSeconds(4)),
            delays,
        )
        assertEquals(4, 1 + delays.size, "initial delivery plus three retries")
    }

    @Test
    fun doesNotRetryPermanentFailure() {
        val failure =
            PermanentChannelActivityException(
                "channel/server conflict",
                IllegalStateException("conflict"),
            )

        assertEquals(emptyList(), policy.delaysFor(failure))
    }
}
