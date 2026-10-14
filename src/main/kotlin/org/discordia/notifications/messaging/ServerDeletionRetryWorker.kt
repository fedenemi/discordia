package org.discordia.notifications.messaging

import org.discordia.notifications.application.ServerDeletionWorkHandler
import org.springframework.context.annotation.Profile
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

/** Advances bounded server cleanup and retries its stable acknowledgement outbox. */
@Component
@Profile("!migration")
class ServerDeletionRetryWorker(private val handler: ServerDeletionWorkHandler) {
    @Scheduled(fixedDelay = POLL_INTERVAL_MILLIS)
    fun processDueWork() {
        try {
            handler.cleanPendingServers()
        } finally {
            handler.publishPendingAcknowledgements()
        }
    }

    private companion object {
        const val POLL_INTERVAL_MILLIS = 1_000L
    }
}
