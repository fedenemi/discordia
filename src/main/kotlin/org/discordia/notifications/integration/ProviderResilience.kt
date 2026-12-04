package org.discordia.notifications.integration

import java.net.http.HttpTimeoutException
import java.time.Duration
import java.util.concurrent.ThreadLocalRandom
import org.discordia.notifications.application.DependencyUnavailableException
import org.slf4j.LoggerFactory

/**
 * One provider attempt failed in a way that says nothing about the request itself: the connection
 * failed, no complete response arrived in time, or the answer was 502, 503 or 504. Only this
 * failure is retried and only this failure counts against the circuit breaker. It never leaves this
 * package; [ProviderCallGuard] turns it into [DependencyUnavailableException].
 */
internal class TransientProviderFailure(cause: Throwable) :
    RuntimeException("Transient provider failure", cause)

/** Signals that the breaker rejected a call without contacting the provider. */
internal class ProviderCircuitOpenException(provider: String) :
    RuntimeException("$provider circuit breaker is open")

/**
 * How often and how long to wait before repeating an idempotent provider read.
 *
 * The wait ceiling doubles with every retry, from [initialBackoff] up to [maxBackoff]. The actual
 * wait is drawn from the upper half of that ceiling, so callers that failed together do not retry
 * together. Until the ceiling reaches [maxBackoff], each wait is at least as long as the one
 * before.
 */
data class ProviderRetryPolicy(
    val maxAttempts: Int,
    val initialBackoff: Duration,
    val maxBackoff: Duration,
) {
    init {
        require(maxAttempts >= 1) { "maxAttempts must be at least 1" }
        require(!initialBackoff.isZero && !initialBackoff.isNegative) {
            "initialBackoff must be positive"
        }
        require(maxBackoff >= initialBackoff) { "maxBackoff must not be below initialBackoff" }
    }

    /** Wait before retry number [retry], where the first retry is 1 and [random] is in `[0, 1)`. */
    fun backoff(retry: Int, random: Double): Duration {
        var ceiling = initialBackoff
        repeat(retry - 1) { ceiling = minOf(maxBackoff, ceiling.multipliedBy(2)) }
        val half = ceiling.dividedBy(2)
        return half.plusNanos((half.toNanos() * random).toLong())
    }
}

/**
 * Stops calling a provider that keeps failing, so requests fail at once instead of each waiting for
 * its own timeout while the provider is down or starting.
 * - Closed: calls pass. [failureThreshold] transient failures in a row open the breaker; any answer
 *   from the provider resets the count.
 * - Open: calls are rejected without network I/O for [openDuration].
 * - Half-open: after that time one trial call passes and the others are still rejected. An answer
 *   closes the breaker; a transient failure opens it for another [openDuration].
 *
 * The state lives in this process only: each Notifications instance learns about a failing provider
 * on its own, and a restart begins closed. A call that ends without a verdict, such as an
 * interrupted thread or a response this service refuses to read, changes nothing.
 */
class ProviderCircuitBreaker(
    val provider: String,
    private val failureThreshold: Int,
    private val openDuration: Duration,
    private val nanoTime: () -> Long = System::nanoTime,
) {
    enum class State {
        CLOSED,
        OPEN,
        HALF_OPEN,
    }

    private enum class Outcome {
        ANSWERED,
        FAILED,
        NO_VERDICT,
    }

    private val lock = Any()
    private var current = State.CLOSED
    private var consecutiveFailures = 0
    private var openedAtNanos = 0L
    private var trialInFlight = false

    init {
        require(failureThreshold >= 1) { "failureThreshold must be at least 1" }
        require(!openDuration.isZero && !openDuration.isNegative) {
            "openDuration must be positive"
        }
    }

    val state: State
        get() = synchronized(lock) { current }

    /** Runs [attempt] unless the breaker rejects it, and records what the attempt showed. */
    internal fun <T> call(attempt: () -> T): T {
        val trial = admit()
        var outcome = Outcome.NO_VERDICT
        try {
            return attempt().also { outcome = Outcome.ANSWERED }
        } catch (failure: TransientProviderFailure) {
            outcome = Outcome.FAILED
            throw failure
        } finally {
            record(trial, outcome)
        }
    }

    /** Returns whether the admitted call is the half-open trial; throws when it is rejected. */
    private fun admit(): Boolean = update {
        when (current) {
            State.CLOSED -> false
            State.OPEN -> {
                if (nanoTime() - openedAtNanos < openDuration.toNanos()) {
                    throw ProviderCircuitOpenException(provider)
                }
                current = State.HALF_OPEN
                trialInFlight = true
                true
            }
            State.HALF_OPEN -> {
                if (trialInFlight) throw ProviderCircuitOpenException(provider)
                trialInFlight = true
                true
            }
        }
    }

    private fun record(trial: Boolean, outcome: Outcome) {
        update { if (trial) recordTrial(outcome) else recordOrdinaryCall(outcome) }
    }

    private fun recordTrial(outcome: Outcome) {
        trialInFlight = false
        when (outcome) {
            Outcome.ANSWERED -> close()
            Outcome.FAILED -> open()
            Outcome.NO_VERDICT -> Unit
        }
    }

    private fun recordOrdinaryCall(outcome: Outcome) {
        // A call admitted before the breaker opened says nothing about the provider now.
        if (current != State.CLOSED) return
        when (outcome) {
            Outcome.ANSWERED -> consecutiveFailures = 0
            Outcome.FAILED -> {
                consecutiveFailures += 1
                if (consecutiveFailures >= failureThreshold) open()
            }
            Outcome.NO_VERDICT -> Unit
        }
    }

    private fun open() {
        current = State.OPEN
        openedAtNanos = nanoTime()
    }

    private fun close() {
        current = State.CLOSED
        consecutiveFailures = 0
    }

    /** Applies [change] under the lock and reports a state transition after releasing it. */
    private fun <T> update(change: () -> T): T {
        val (result, before, after) =
            synchronized(lock) {
                val before = current
                Triple(change(), before, current)
            }
        if (before != after) {
            logger.warn(
                "Provider circuit breaker changed state: provider={} from={} to={}",
                provider,
                before,
                after,
            )
        }
        return result
    }

    private companion object {
        private val logger = LoggerFactory.getLogger(ProviderCircuitBreaker::class.java)
    }
}

/**
 * Runs one idempotent provider read through the provider's circuit breaker and repeats it after a
 * transient failure.
 *
 * Every attempt and every wait fits inside the deadline the caller already had, so a retry can
 * never make a request slower than its existing bound. When the attempts, the deadline or the
 * breaker stop the call, the caller gets the same [DependencyUnavailableException] an unreachable
 * provider produced before this guard existed.
 *
 * Use it only for reads the provider can safely receive twice. A state-changing request must not be
 * sent through [call], because a timed-out attempt may already have been applied.
 */
class ProviderCallGuard(
    private val breaker: ProviderCircuitBreaker,
    private val retry: ProviderRetryPolicy,
    private val pause: (Duration) -> Unit = { Thread.sleep(it) },
) {
    /** Calls [attempt] with the time left until [deadlineNanos] on the `System.nanoTime` clock. */
    fun <T> call(deadlineNanos: Long, attempt: (remaining: Duration) -> T): T {
        var failures = 0
        while (true) {
            val remainingNanos = deadlineNanos - System.nanoTime()
            if (remainingNanos <= 0) {
                throw gaveUp("deadline", HttpTimeoutException("Provider call deadline passed"))
            }
            try {
                return breaker.call { attempt(Duration.ofNanos(remainingNanos)) }
            } catch (failure: TransientProviderFailure) {
                failures += 1
                waitBeforeRetry(failures, deadlineNanos, failure)
            } catch (failure: ProviderCircuitOpenException) {
                throw gaveUp("circuit_open", failure)
            }
        }
    }

    /** Waits for the next attempt, or gives up when no attempt or no time for the wait is left. */
    private fun waitBeforeRetry(
        failures: Int,
        deadlineNanos: Long,
        failure: TransientProviderFailure,
    ) {
        if (failures >= retry.maxAttempts) throw gaveUp("attempts_exhausted", failure.cause)
        val delay = retry.backoff(failures, ThreadLocalRandom.current().nextDouble())
        if (System.nanoTime() + delay.toNanos() >= deadlineNanos) {
            throw gaveUp("deadline", failure.cause)
        }
        logger.debug(
            "Provider read will be retried: provider={} failed_attempts={} wait_ms={}",
            breaker.provider,
            failures,
            delay.toMillis(),
        )
        try {
            pause(delay)
        } catch (interrupted: InterruptedException) {
            Thread.currentThread().interrupt()
            throw DependencyUnavailableException(interrupted)
        }
    }

    /** Records why the read was abandoned; the caller still sees only the sanitized failure. */
    private fun gaveUp(reason: String, cause: Throwable?): DependencyUnavailableException {
        logger.warn("Provider read abandoned: provider={} reason={}", breaker.provider, reason)
        return DependencyUnavailableException(cause)
    }

    private companion object {
        private val logger = LoggerFactory.getLogger(ProviderCallGuard::class.java)
    }
}
