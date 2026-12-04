package org.discordia.notifications.integration

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import java.io.IOException
import java.time.Duration
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import kotlin.test.assertTrue
import org.discordia.notifications.application.DependencyUnavailableException
import org.junit.jupiter.api.Test
import org.slf4j.LoggerFactory

class ProviderResilienceTests {

    private var nowNanos = 0L

    @Test
    fun backoffCeilingDoublesFromTheInitialValueUpToTheMaximum() {
        val policy = policy(maxAttempts = 6)

        val shortest = (1..5).map { policy.backoff(it, 0.0).toMillis() }
        val longest = (1..5).map { policy.backoff(it, 0.999_999).toMillis() }

        assertEquals(listOf(50L, 100L, 200L, 400L, 500L), shortest)
        assertEquals(listOf(99L, 199L, 399L, 799L, 999L), longest)
    }

    @Test
    fun transientFailuresAreRetriedWithGrowingWaitsUntilTheAttemptLimit() {
        val pauses = mutableListOf<Duration>()
        val guard = guard(policy(maxAttempts = 4), pauses = pauses)
        val cause = IOException("connection reset")
        var attempts = 0

        val failure =
            assertFailsWith<DependencyUnavailableException> {
                guard.call(farDeadline()) {
                    attempts += 1
                    throw TransientProviderFailure(cause)
                }
            }

        assertEquals(4, attempts)
        assertEquals("Dependency unavailable", failure.message)
        assertSame(cause, failure.cause)
        assertEquals(3, pauses.size)
        assertTrue(pauses[0] >= Duration.ofMillis(50) && pauses[0] < Duration.ofMillis(100))
        assertTrue(pauses[1] >= Duration.ofMillis(100) && pauses[1] < Duration.ofMillis(200))
        assertTrue(pauses[2] >= Duration.ofMillis(200) && pauses[2] < Duration.ofMillis(400))
    }

    @Test
    fun aRetryThatSucceedsReturnsTheAnswer() {
        val pauses = mutableListOf<Duration>()
        val guard = guard(pauses = pauses)
        var attempts = 0

        val answer =
            guard.call(farDeadline()) {
                attempts += 1
                if (attempts == 1) throw TransientProviderFailure(IOException("starting"))
                "answer"
            }

        assertEquals("answer", answer)
        assertEquals(2, attempts)
        assertEquals(1, pauses.size)
    }

    @Test
    fun otherFailuresAreNeverRetried() {
        val pauses = mutableListOf<Duration>()
        val guard = guard(pauses = pauses)
        var attempts = 0

        assertFailsWith<DependencyUnavailableException> {
            guard.call(farDeadline()) {
                attempts += 1
                throw DependencyUnavailableException(IllegalStateException("status 400"))
            }
        }

        assertEquals(1, attempts)
        assertTrue(pauses.isEmpty())
    }

    @Test
    fun noAttemptStartsAfterTheDeadlineAndNoWaitCrossesIt() {
        val pauses = mutableListOf<Duration>()
        val guard = guard(pauses = pauses)
        var attempts = 0

        assertFailsWith<DependencyUnavailableException> {
            guard.call(System.nanoTime() - 1) { attempts += 1 }
        }
        assertEquals(0, attempts)

        // Less time is left than the shortest possible first wait of 50 ms.
        assertFailsWith<DependencyUnavailableException> {
            guard.call(System.nanoTime() + Duration.ofMillis(40).toNanos()) {
                attempts += 1
                throw TransientProviderFailure(IOException("slow"))
            }
        }
        assertEquals(1, attempts)
        assertTrue(pauses.isEmpty())
    }

    @Test
    fun attemptsReceiveOnlyTheTimeLeftBeforeTheDeadline() {
        val budget = Duration.ofSeconds(30)
        var remaining = Duration.ZERO

        guard().call(System.nanoTime() + budget.toNanos()) { remaining = it }

        assertTrue(remaining <= budget && remaining > budget.minusSeconds(5), "$remaining")
    }

    @Test
    fun anInterruptedWaitStopsRetryingAndKeepsTheInterruptFlag() {
        val breaker = breaker()
        val guard =
            ProviderCallGuard(breaker, policy()) { throw InterruptedException("shutting down") }

        try {
            assertFailsWith<DependencyUnavailableException> {
                guard.call(farDeadline()) { throw TransientProviderFailure(IOException("down")) }
            }
            assertTrue(Thread.currentThread().isInterrupted)
        } finally {
            Thread.interrupted()
        }
    }

    @Test
    fun breakerOpensAfterConsecutiveTransientFailuresAndThenFailsFast() {
        val breaker = breaker(failureThreshold = 3)
        val guard = guard(policy(maxAttempts = 1), breaker)
        var attempts = 0
        val failing: (Duration) -> Unit = {
            attempts += 1
            throw TransientProviderFailure(IOException("down"))
        }

        repeat(2) {
            assertFailsWith<DependencyUnavailableException> { guard.call(farDeadline(), failing) }
        }
        assertEquals(ProviderCircuitBreaker.State.CLOSED, breaker.state)
        assertFailsWith<DependencyUnavailableException> { guard.call(farDeadline(), failing) }
        assertEquals(ProviderCircuitBreaker.State.OPEN, breaker.state)

        val rejected =
            assertFailsWith<DependencyUnavailableException> { guard.call(farDeadline(), failing) }

        assertEquals(3, attempts, "an open breaker must not contact the provider")
        assertEquals("Dependency unavailable", rejected.message)
        assertTrue(rejected.cause is ProviderCircuitOpenException)
    }

    @Test
    fun anOpenBreakerStopsTheRetriesOfTheCallThatOpenedIt() {
        val pauses = mutableListOf<Duration>()
        val breaker = breaker(failureThreshold = 2)
        val guard = guard(policy(maxAttempts = 5), breaker, pauses)
        var attempts = 0

        assertFailsWith<DependencyUnavailableException> {
            guard.call(farDeadline()) {
                attempts += 1
                throw TransientProviderFailure(IOException("down"))
            }
        }

        assertEquals(2, attempts)
        assertEquals(ProviderCircuitBreaker.State.OPEN, breaker.state)
    }

    @Test
    fun anAnswerResetsTheFailureCountAndOtherFailuresDoNotCount() {
        val breaker = breaker(failureThreshold = 2)
        val guard = guard(policy(maxAttempts = 1), breaker)
        val transient: (Duration) -> Unit = { throw TransientProviderFailure(IOException("down")) }

        assertFailsWith<DependencyUnavailableException> { guard.call(farDeadline(), transient) }
        guard.call(farDeadline()) { "answered" }
        assertFailsWith<DependencyUnavailableException> { guard.call(farDeadline(), transient) }
        repeat(5) {
            assertFailsWith<DependencyUnavailableException> {
                guard.call(farDeadline()) { throw DependencyUnavailableException() }
            }
        }

        assertEquals(ProviderCircuitBreaker.State.CLOSED, breaker.state)
    }

    @Test
    fun halfOpenAdmitsOneTrialThatClosesTheBreakerWhenTheProviderAnswers() {
        val breaker = openBreaker()
        nowNanos += OPEN_DURATION.toNanos() - 1
        assertFailsWith<ProviderCircuitOpenException> { breaker.call { "too early" } }

        nowNanos += 1
        val answer = breaker.call {
            assertEquals(ProviderCircuitBreaker.State.HALF_OPEN, breaker.state)
            assertFailsWith<ProviderCircuitOpenException> { breaker.call { "second trial" } }
            "trial"
        }

        assertEquals("trial", answer)
        assertEquals(ProviderCircuitBreaker.State.CLOSED, breaker.state)
        assertEquals("closed again", breaker.call { "closed again" })
    }

    @Test
    fun aFailedTrialOpensTheBreakerForAnotherFullWait() {
        val breaker = openBreaker()
        nowNanos += OPEN_DURATION.toNanos()

        assertFailsWith<TransientProviderFailure> {
            breaker.call { throw TransientProviderFailure(IOException("still down")) }
        }

        assertEquals(ProviderCircuitBreaker.State.OPEN, breaker.state)
        nowNanos += OPEN_DURATION.toNanos() - 1
        assertFailsWith<ProviderCircuitOpenException> { breaker.call { "too early" } }
        nowNanos += 1
        assertEquals("recovered", breaker.call { "recovered" })
        assertEquals(ProviderCircuitBreaker.State.CLOSED, breaker.state)
    }

    @Test
    fun aTrialWithoutAVerdictLeavesTheBreakerHalfOpenForTheNextTrial() {
        val breaker = openBreaker()
        nowNanos += OPEN_DURATION.toNanos()

        assertFailsWith<DependencyUnavailableException> {
            breaker.call { throw DependencyUnavailableException(InterruptedException()) }
        }

        assertEquals(ProviderCircuitBreaker.State.HALF_OPEN, breaker.state)
        assertEquals("next trial", breaker.call { "next trial" })
        assertEquals(ProviderCircuitBreaker.State.CLOSED, breaker.state)
    }

    @Test
    fun everyStateChangeIsLoggedAtWarnWithTheProviderName() {
        val events = ListAppender<ILoggingEvent>().apply { start() }
        val logger = LoggerFactory.getLogger(ProviderCircuitBreaker::class.java) as Logger
        logger.addAppender(events)
        try {
            val breaker = openBreaker()
            nowNanos += OPEN_DURATION.toNanos()
            breaker.call { "recovered" }
        } finally {
            logger.detachAppender(events)
        }

        assertTrue(events.list.all { it.level == Level.WARN })
        assertEquals(
            listOf(
                "Provider circuit breaker changed state: provider=Fixture from=CLOSED to=OPEN",
                "Provider circuit breaker changed state: provider=Fixture from=OPEN to=HALF_OPEN",
                "Provider circuit breaker changed state: provider=Fixture from=HALF_OPEN to=CLOSED",
            ),
            events.list.map { it.formattedMessage },
        )
    }

    private fun openBreaker(): ProviderCircuitBreaker =
        breaker(failureThreshold = 1).also { breaker ->
            assertFailsWith<TransientProviderFailure> {
                breaker.call { throw TransientProviderFailure(IOException("down")) }
            }
            assertEquals(ProviderCircuitBreaker.State.OPEN, breaker.state)
        }

    private fun breaker(failureThreshold: Int = 5) =
        ProviderCircuitBreaker("Fixture", failureThreshold, OPEN_DURATION) { nowNanos }

    private fun policy(maxAttempts: Int = 3) =
        ProviderRetryPolicy(maxAttempts, Duration.ofMillis(100), Duration.ofSeconds(1))

    private fun guard(
        policy: ProviderRetryPolicy = policy(),
        breaker: ProviderCircuitBreaker = breaker(),
        pauses: MutableList<Duration> = mutableListOf(),
    ) = ProviderCallGuard(breaker, policy) { pauses += it }

    private fun farDeadline(): Long = System.nanoTime() + Duration.ofMinutes(1).toNanos()

    private companion object {
        private val OPEN_DURATION = Duration.ofSeconds(10)
    }
}
