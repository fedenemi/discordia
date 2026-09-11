package org.discordia.notifications.messaging

import java.time.Duration
import kotlin.test.assertEquals
import org.discordia.notifications.application.PermanentMembershipException
import org.junit.jupiter.api.Test
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.dao.TransientDataAccessResourceException

class MembershipRetryPolicyTests {

    private val policy = MembershipRetryPolicy()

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
    fun doesNotRetryPermanentApplicationFailure() {
        val failure =
            PermanentMembershipException("membership conflict", IllegalStateException("conflict"))

        assertEquals(emptyList(), policy.delaysFor(failure))
    }

    @Test
    fun doesNotRetryExplicitNonRequeueRejectionAnywhereInCauseChain() {
        val rejection = AmqpRejectAndDontRequeueException("malformed")

        assertEquals(emptyList(), policy.delaysFor(IllegalStateException("wrapper", rejection)))
    }
}
