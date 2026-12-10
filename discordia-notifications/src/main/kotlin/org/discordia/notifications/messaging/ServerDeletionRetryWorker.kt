package org.discordia.notifications.messaging

import jakarta.annotation.PostConstruct
import jakarta.annotation.PreDestroy
import org.discordia.notifications.application.ServerDeletionWorkHandler
import org.discordia.notifications.application.WorkSignal
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/** Advances bounded server cleanup and retries its stable acknowledgement outbox. */
@Component
@Profile("!migration")
class ServerDeletionRetryWorker(
    private val handler: ServerDeletionWorkHandler,
    work: WorkSignal = WorkSignal(),
) {

    private val loop =
        SignalledWorkLoop("server-deletion", work, POLL_INTERVAL_MILLIS) {
            processDueWork().let { false }
        }

    @PostConstruct fun start() = loop.start()

    @PreDestroy fun stop() = loop.stop()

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
