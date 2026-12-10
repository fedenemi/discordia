package org.discordia.notifications.application

import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.transaction.support.TransactionSynchronization
import org.springframework.transaction.support.TransactionSynchronizationManager

/** The wake is a coalescing hint raised only by committed work. */
@Timeout(10)
class UnreadPublicationWakeTests {
    @AfterEach
    fun clearSynchronization() {
        if (TransactionSynchronizationManager.isSynchronizationActive())
            TransactionSynchronizationManager.clearSynchronization()
    }

    @Test
    fun aSignalEndsTheWaitAndSeveralSignalsCoalesceIntoOneWakeUp() {
        val wake = UnreadPublicationWake()
        assertFalse(wake.await(20))
        repeat(3) { wake.signal() }
        assertTrue(wake.await(5_000))
        assertFalse(wake.await(20))
    }

    @Test
    fun aSignalRaisedWhileNobodyWaitsIsNotLost() {
        val wake = UnreadPublicationWake()
        wake.signal()
        assertTrue(wake.await(0))
    }

    @Test
    fun insideATransactionTheSignalWaitsForTheCommitAndARollbackRaisesNone() {
        val wake = UnreadPublicationWake()

        TransactionSynchronizationManager.initSynchronization()
        wake.signalAfterCommit()
        assertFalse(wake.await(20))
        TransactionSynchronizationManager.getSynchronizations().forEach { it.afterCommit() }
        assertTrue(wake.await(5_000))
        TransactionSynchronizationManager.clearSynchronization()

        TransactionSynchronizationManager.initSynchronization()
        wake.signalAfterCommit()
        TransactionSynchronizationManager.getSynchronizations().forEach {
            it.afterCompletion(TransactionSynchronization.STATUS_ROLLED_BACK)
        }
        assertFalse(wake.await(20))
    }

    @Test
    fun withoutATransactionTheSignalIsImmediate() {
        val wake = UnreadPublicationWake()
        wake.signalAfterCommit()
        assertTrue(wake.await(0))
    }
}
