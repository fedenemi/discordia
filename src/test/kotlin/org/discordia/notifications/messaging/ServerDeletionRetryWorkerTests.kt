package org.discordia.notifications.messaging

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import org.discordia.notifications.application.ServerDeletionWorkHandler
import org.junit.jupiter.api.Test

class ServerDeletionRetryWorkerTests {
    @Test
    fun cleansBeforePublishingPendingAcknowledgements() {
        val calls = mutableListOf<String>()
        val worker =
            ServerDeletionRetryWorker(
                handler(clean = { calls += "clean" }, publish = { calls += "publish" })
            )

        worker.processDueWork()

        assertEquals(listOf("clean", "publish"), calls)
    }

    @Test
    fun stillPublishesWhenTheCleanupScanFails() {
        var publishCalls = 0
        val worker =
            ServerDeletionRetryWorker(
                handler(
                    clean = { error("synthetic cleanup failure") },
                    publish = { publishCalls += 1 },
                )
            )

        assertFailsWith<IllegalStateException> { worker.processDueWork() }
        assertEquals(1, publishCalls)
    }

    private fun handler(clean: () -> Unit, publish: () -> Unit): ServerDeletionWorkHandler =
        object : ServerDeletionWorkHandler {
            override fun cleanPendingServers() = clean()

            override fun publishPendingAcknowledgements() = publish()
        }
}
