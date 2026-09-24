package org.discordia.notifications.messaging

import org.discordia.notifications.application.ChannelDeletionWorkHandler
import org.springframework.context.annotation.Profile
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

/** Scans bounded cleanup work and publishes pending deletion acknowledgements. */
@Component
@Profile("!migration")
class ChannelDeletionRetryWorker(private val handler: ChannelDeletionWorkHandler) {

    /**
     * Cleanup failures leave their database work intact. Pending acknowledgements must still be
     * published when the cleanup scan itself fails, because other channels may already be done.
     */
    @Scheduled(fixedDelay = POLL_INTERVAL_MILLIS)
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
