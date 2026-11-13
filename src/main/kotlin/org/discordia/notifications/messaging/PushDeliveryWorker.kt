package org.discordia.notifications.messaging

import org.discordia.notifications.application.PushDelivery
import org.slf4j.LoggerFactory
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.dao.DataAccessException
import org.springframework.scheduling.annotation.Scheduled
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
class PushDeliveryWorker(private val delivery: PushDelivery) {
    private val logger = LoggerFactory.getLogger(PushDeliveryWorker::class.java)

    @Scheduled(fixedDelay = POLL_INTERVAL_MILLIS)
    fun deliverDueWork() {
        try {
            repeat(MAX_DELIVERIES_PER_RUN) { if (!delivery.deliverNext()) return }
        } catch (failure: DataAccessException) {
            logger.warn("Push delivery run stopped: {}", failure.javaClass.simpleName)
        }
    }

    private companion object {
        /** Keeps notices prompt without a busy loop when the queue is empty. */
        const val POLL_INTERVAL_MILLIS: Long = 500

        /** Bounds one run so a burst cannot monopolize the scheduler thread. */
        const val MAX_DELIVERIES_PER_RUN = 50
    }
}
