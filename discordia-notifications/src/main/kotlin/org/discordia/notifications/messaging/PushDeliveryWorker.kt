package org.discordia.notifications.messaging

import jakarta.annotation.PostConstruct
import jakarta.annotation.PreDestroy
import org.discordia.notifications.application.PushDelivery
import org.discordia.notifications.application.WorkSignal
import org.slf4j.LoggerFactory
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.dao.DataAccessException
import org.springframework.stereotype.Component

/**
 * Drains due push work in bounded runs.
 *
 * Each process runs one worker thread; several processes may run concurrently because claims use
 * `SKIP LOCKED` and leases. A database failure ends the current run and the next run retries, so a
 * transient outage delays notices instead of crashing the scheduler.
 */
@Component
@Profile("!migration")
@ConditionalOnProperty(prefix = "discordia.push", name = ["enabled"], havingValue = "true")
class PushDeliveryWorker(private val delivery: PushDelivery, work: WorkSignal = WorkSignal()) {

    private val loop =
        SignalledWorkLoop("push-delivery", work, POLL_INTERVAL_MILLIS) { deliverDueWork() }

    @PostConstruct fun start() = loop.start()

    @PreDestroy fun stop() = loop.stop()

    private val logger = LoggerFactory.getLogger(PushDeliveryWorker::class.java)

    /** Returns true when at least one notice was attempted, so the loop stays attentive. */
    fun deliverDueWork(): Boolean {
        var attempted = false
        try {
            repeat(MAX_DELIVERIES_PER_RUN) {
                if (!delivery.deliverNext()) return attempted
                attempted = true
            }
        } catch (failure: DataAccessException) {
            logger.warn("Push delivery run stopped: {}", failure.javaClass.simpleName)
        }
        return attempted
    }

    private companion object {
        /** Cadence while work is expected; an idle worker waits for a signal instead. */
        const val POLL_INTERVAL_MILLIS: Long = 500

        /** Bounds one run so a burst cannot monopolize the scheduler thread. */
        const val MAX_DELIVERIES_PER_RUN = 50
    }
}
