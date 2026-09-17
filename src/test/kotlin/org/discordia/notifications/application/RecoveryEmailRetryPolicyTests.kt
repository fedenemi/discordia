package org.discordia.notifications.application

import java.time.Duration
import kotlin.test.assertEquals
import org.junit.jupiter.api.Test

class RecoveryEmailRetryPolicyTests {
    private val policy = RecoveryEmailRetryPolicy()

    @Test
    fun appliesOneTwoFourAndEightSecondDelaysBeforeTheFifthAttempt() {
        val retryDelays =
            (1..4).map { attempt ->
                (policy.decide(attempt.toShort()) as RecoveryRetryDecision.RetryAfter).delay
            }

        assertEquals(listOf(1L, 2L, 4L, 8L).map(Duration::ofSeconds), retryDelays)
        assertEquals(RecoveryRetryDecision.Exhausted, policy.decide(5))
    }
}
