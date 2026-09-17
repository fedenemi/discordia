package org.discordia.notifications.messaging

import org.discordia.notifications.application.PermanentRecoveryEmailException
import org.discordia.notifications.application.RecoveryEmailRetryHandler
import org.springframework.boot.autoconfigure.condition.ConditionalOnBean
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

/** Periodically drains a bounded amount of PostgreSQL-owned recovery-email retry work. */
@Component
@Profile("!migration")
@ConditionalOnBean(RecoveryEmailRetryHandler::class)
@ConditionalOnProperty(
    prefix = "discordia.recovery-email",
    name = ["enabled"],
    havingValue = "true",
)
class RecoveryEmailRetryWorker(private val handler: RecoveryEmailRetryHandler) {

    /** Processes due jobs without allowing one terminal delivery to stop later scheduled runs. */
    @Scheduled(fixedDelay = POLL_INTERVAL_MILLIS)
    fun processDueWork() {
        repeat(MAX_JOBS_PER_RUN) { if (!processOne()) return }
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
