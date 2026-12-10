package org.discordia.notifications.messaging

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.discordia.notifications.application.WorkSignal
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout

/** Workers look when signalled or while work is expected, and survive their own failures. */
@Timeout(20)
class SignalledWorkLoopTests {
    @Test
    fun aSignalIsSeenEvenWhenRaisedBeforeTheWaitAndSeveralCountOnce() {
        val signal = WorkSignal()
        val seen = signal.current()
        repeat(3) { signal.signal() }
        val after = signal.awaitAfter(seen, 5_000)
        assertTrue(after > seen)
        // Nothing newer than what was just observed: the wait runs out instead.
        assertEquals(after, signal.awaitAfter(after, 30))
    }

    @Test
    fun runsAtStartKeepsItsCadenceWhileWorkIsExpectedAndStopsWhenAsked() {
        val runs = AtomicInteger()
        val several = CountDownLatch(4)
        val loop =
            SignalledWorkLoop("test-loop", WorkSignal(), activeIntervalMillis = 10) {
                runs.incrementAndGet()
                several.countDown()
                false
            }
        loop.start()
        assertTrue(several.await(10, TimeUnit.SECONDS))
        loop.stop()
        val afterStop = runs.get()
        Thread.sleep(100)
        assertEquals(afterStop, runs.get())
    }

    @Test
    fun aSignalWakesAWaitingWorkerWithoutWaitingForItsInterval() {
        val signal = WorkSignal()
        val first = CountDownLatch(1)
        val second = CountDownLatch(2)
        val loop =
            SignalledWorkLoop("test-loop", signal, activeIntervalMillis = 60_000) {
                first.countDown()
                second.countDown()
                false
            }
        loop.start()
        assertTrue(first.await(10, TimeUnit.SECONDS))
        signal.signal()
        assertTrue(second.await(10, TimeUnit.SECONDS))
        loop.stop()
    }

    @Test
    fun aFailingRunDoesNotEndTheLoop() {
        val runs = CountDownLatch(3)
        val loop =
            SignalledWorkLoop("test-loop", WorkSignal(), activeIntervalMillis = 10) {
                runs.countDown()
                throw IllegalStateException("test-only")
            }
        loop.start()
        assertTrue(runs.await(10, TimeUnit.SECONDS))
        loop.stop()
    }
}
