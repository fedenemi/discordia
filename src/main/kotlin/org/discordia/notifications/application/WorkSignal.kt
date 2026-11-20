package org.discordia.notifications.application

import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/**
 * Tells every background worker in this process that something may have been queued.
 *
 * Event consumers raise it after they handle a message, because that is when deletion cleanup, a
 * push notice or an email retry can first exist. It is a broadcast hint, not a queue: workers
 * compare a counter, so a signal raised while a worker is busy is still seen, and several signals
 * cost one wake-up. The database tables remain the record of work; each worker also sweeps on its
 * own, which covers work queued by another process and anything a hint missed.
 */
@Component
@Profile("!migration")
class WorkSignal {
    private val monitor = Object()
    private var raised = 0L

    /** Wakes every waiting worker. */
    fun signal() {
        synchronized(monitor) {
            raised += 1
            monitor.notifyAll()
        }
    }

    /** The current counter; pass it to [awaitAfter] to wait for a later signal. */
    fun current(): Long = synchronized(monitor) { raised }

    /**
     * Waits until a signal newer than [seen] exists or the timeout passes, and returns the counter
     * at that moment. A result greater than [seen] means a signal arrived.
     */
    @Throws(InterruptedException::class)
    fun awaitAfter(seen: Long, timeoutMillis: Long): Long {
        val deadline = System.nanoTime() + timeoutMillis.coerceAtLeast(0) * 1_000_000
        synchronized(monitor) {
            while (raised == seen) {
                val remaining = (deadline - System.nanoTime()) / 1_000_000
                if (remaining <= 0) break
                monitor.wait(remaining)
            }
            return raised
        }
    }
}
