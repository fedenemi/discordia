package org.discordia.notifications.messaging

import jakarta.annotation.PostConstruct
import jakarta.annotation.PreDestroy
import org.discordia.notifications.application.ChannelDeletionWorkHandler
import org.discordia.notifications.application.WorkSignal
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/** Scans bounded cleanup work and publishes pending deletion acknowledgements. */
@Component
@Profile("!migration")
class ChannelDeletionRetryWorker(
    private val handler: ChannelDeletionWorkHandler,
    work: WorkSignal = WorkSignal(),
) {

    private val loop =
        SignalledWorkLoop("channel-deletion", work, POLL_INTERVAL_MILLIS) {
            processDueWork().let { false }
        }

    @PostConstruct fun start() = loop.start()

    @PreDestroy fun stop() = loop.stop()

    /**
     * Cleanup failures leave their database work intact. Pending acknowledgements must still be
     * published when the cleanup scan itself fails, because other channels may already be done.
     */
    fun processDueWork() {
        try {
            handler.cleanPendingChannels()
        } finally {
            handler.publishPendingAcknowledgements()
        }
    }

    private companion object {
        /** Finds new and retried work promptly without adding a runtime configuration setting. */
        const val POLL_INTERVAL_MILLIS = 1_000L
    }
}
