package org.discordia.notifications.messaging

import org.discordia.notifications.application.WorkSignal
import org.slf4j.LoggerFactory

/**
 * Runs one background worker on its own daemon thread, busy only when there may be work.
 *
 * These workers used to query their tables on a fixed delay of 0.5 to 1 second for the life of the
 * process. This loop keeps that cadence only for [ACTIVE_WINDOW_MILLIS] after a reason to expect
 * work: process start (work may be left from before a restart), a [WorkSignal] from an event
 * consumer, or a run that reported doing something. That window covers the short retry deadlines
 * the tables hold. Outside it the worker sleeps until the next signal and otherwise looks only
 * every [IDLE_SWEEP_MILLIS], which is what finds work queued by another process and retries with
 * long deadlines. Such a retry can therefore start up to one sweep late.
 *
 * A failing run is logged by type only and never ends the loop.
 */
class SignalledWorkLoop(
    private val name: String,
    private val signal: WorkSignal,
    private val activeIntervalMillis: Long,
    private val work: () -> Boolean,
) {
    private val logger = LoggerFactory.getLogger(SignalledWorkLoop::class.java)
    @Volatile private var thread: Thread? = null
    @Volatile private var stopped = false

    @Synchronized
    fun start() {
        if (stopped || thread != null) return
        thread =
            Thread(::run, name).also {
                it.isDaemon = true
                it.start()
            }
    }

    @Synchronized
    fun stop() {
        stopped = true
        signal.signal()
        val running = thread ?: return
        thread = null
        try {
            running.join(STOP_WAIT_MILLIS)
            if (running.isAlive) running.interrupt()
        } catch (_: InterruptedException) {
            running.interrupt()
            Thread.currentThread().interrupt()
        }
    }

    private fun run() {
        var seen = signal.current()
        var activeUntil = System.nanoTime() + ACTIVE_WINDOW_MILLIS * 1_000_000
        while (!stopped) {
            if (runSafely()) activeUntil = System.nanoTime() + ACTIVE_WINDOW_MILLIS * 1_000_000
            if (stopped) return
            val active = System.nanoTime() < activeUntil
            val next =
                try {
                    signal.awaitAfter(seen, if (active) activeIntervalMillis else IDLE_SWEEP_MILLIS)
                } catch (_: InterruptedException) {
                    return
                }
            if (next != seen) {
                seen = next
                activeUntil = System.nanoTime() + ACTIVE_WINDOW_MILLIS * 1_000_000
            }
        }
    }

    private fun runSafely(): Boolean =
        try {
            work()
        } catch (failure: Exception) {
            // Table contents and provider details stay out of the log.
            logger.warn("{} run failed: {}", name, failure.javaClass.simpleName)
            false
        }

    companion object {
        const val ACTIVE_WINDOW_MILLIS = 60_000L
        const val IDLE_SWEEP_MILLIS = 30_000L
        private const val STOP_WAIT_MILLIS = 3_000L
    }
}
