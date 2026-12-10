package org.discordia.notifications.messaging

import jakarta.annotation.PostConstruct
import jakarta.annotation.PreDestroy
import org.discordia.notifications.application.PermanentRecoveryEmailException
import org.discordia.notifications.application.RecoveryEmailRetryHandler
import org.discordia.notifications.application.WorkSignal
import org.springframework.boot.autoconfigure.condition.ConditionalOnBean
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/** Drains a bounded amount of PostgreSQL-owned recovery-email retry work when signalled. */
@Component
@Profile("!migration")
@ConditionalOnBean(RecoveryEmailRetryHandler::class)
@ConditionalOnProperty(
    prefix = "discordia.recovery-email",
    name = ["enabled"],
    havingValue = "true",
)
class RecoveryEmailRetryWorker(
    private val handler: RecoveryEmailRetryHandler,
    work: WorkSignal = WorkSignal(),
) {

    private val loop =
        SignalledWorkLoop("recovery-email-retry", work, POLL_INTERVAL_MILLIS) { processDueWork() }

    @PostConstruct fun start() = loop.start()

    @PreDestroy fun stop() = loop.stop()

    /** Processes due jobs without allowing one terminal delivery to stop later scheduled runs. */
    fun processDueWork(): Boolean {
        var processed = false
        repeat(MAX_JOBS_PER_RUN) {
            if (!processOne()) return processed
            processed = true
        }
        return processed
    }

    /** Returns false only when the durable queue currently contains no actionable job. */
    private fun processOne(): Boolean =
        try {
            handler.retryNext()
        } catch (_: PermanentRecoveryEmailException) {
            true
        }

    private companion object {
        /** Keeps each scheduled invocation bounded while still draining small bursts quickly. */
        const val MAX_JOBS_PER_RUN: Int = 10

        /** Finds one-second retries promptly without adding a deployment-level tuning surface. */
        const val POLL_INTERVAL_MILLIS: Long = 1_000
    }
}
