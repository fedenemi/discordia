package org.discordia.notifications.application

import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionSynchronization
import org.springframework.transaction.support.TransactionSynchronizationManager

/**
 * Wakes the unread publisher when a writer commits a pending publication, so the publisher sleeps
 * between events instead of querying the outbox four times a second.
 *
 * The signal is a hint inside one process, never the record of work: the outbox table stays the
 * source of truth and the publisher still looks at it on every timed wake-up. That covers a commit
 * made by another Notifications process (which cannot signal this one), a signal raised while the
 * publisher was busy, and a retry whose deadline passed. The signal is raised only after the
 * commit, because a publisher woken earlier would not see the row yet and would go back to sleep.
 */
@Component
@Profile("!migration")
class UnreadPublicationWake {
    private val pending = Semaphore(0)

    /** Wakes the publisher now. Extra signals coalesce into one wake-up. */
    fun signal() {
        pending.release()
    }

    /** Wakes the publisher once the surrounding transaction commits, or now if there is none. */
    fun signalAfterCommit() {
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            signal()
            return
        }
        TransactionSynchronizationManager.registerSynchronization(
            object : TransactionSynchronization {
                override fun afterCommit() = signal()
            }
        )
    }

    /** Waits for a signal up to the timeout and reports whether one arrived. */
    @Throws(InterruptedException::class)
    fun await(timeoutMillis: Long): Boolean {
        val signalled = pending.tryAcquire(timeoutMillis.coerceAtLeast(0), TimeUnit.MILLISECONDS)
        pending.drainPermits()
        return signalled
    }
}
