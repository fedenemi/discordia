package org.discordia.notifications.messaging

import kotlin.test.assertEquals
import org.discordia.notifications.application.PermanentRecoveryEmailException
import org.discordia.notifications.application.RecoveryEmailRetryHandler
import org.junit.jupiter.api.Test

class RecoveryEmailRetryWorkerTests {

    @Test
    fun drainsDueWorkUntilTheStoreReportsEmpty() {
        var calls = 0
        val worker =
            RecoveryEmailRetryWorker(
                RecoveryEmailRetryHandler {
                    calls += 1
                    calls < 3
                }
            )

        worker.processDueWork()

        assertEquals(3, calls)
    }

    @Test
    fun continuesAfterAnExpectedTerminalDeliveryFailure() {
        var calls = 0
        val terminal =
            PermanentRecoveryEmailException("terminal", IllegalArgumentException("invalid"))
        val worker =
            RecoveryEmailRetryWorker(
                RecoveryEmailRetryHandler {
                    calls += 1
                    if (calls == 1) throw terminal
                    false
                }
            )

        worker.processDueWork()

        assertEquals(2, calls)
    }
}
