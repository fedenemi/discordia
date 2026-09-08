package org.discordia.notifications.controller

import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.discordia.notifications.config.HealthReadinessProperties
import org.mockito.Mockito
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.springframework.boot.health.contributor.Status
import org.springframework.core.task.support.TaskExecutorAdapter
import org.springframework.http.HttpStatus

class HealthControllerTests {

    private val executor = Executors.newVirtualThreadPerTaskExecutor()
    private val taskExecutor = TaskExecutorAdapter(executor)
    private val healthGroupProbe = mock(HealthGroupProbe::class.java)

    @AfterTest
    fun closeExecutor() {
        executor.close()
    }

    @Test
    fun livenessUsesOnlyTheActuatorLivenessGroup() {
        `when`(healthGroupProbe.status("liveness")).thenReturn(Status.UP)
        val controller = HealthController(healthGroupProbe, taskExecutor, readinessProperties())

        val response = controller.liveness()

        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(HealthResponse("ok"), response.body)
        verify(healthGroupProbe).status("liveness")
    }

    @Test
    fun readinessReturnsUnavailableForDownHealth() {
        `when`(healthGroupProbe.status("readiness")).thenReturn(Status.DOWN)
        val controller = HealthController(healthGroupProbe, taskExecutor, readinessProperties())

        val response = controller.readiness()

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.statusCode)
        assertEquals(HealthResponse("unavailable"), response.body)
    }

    @Test
    fun readinessReturnsOkForUpHealth() {
        `when`(healthGroupProbe.status("readiness")).thenReturn(Status.UP)
        val controller = HealthController(healthGroupProbe, taskExecutor, readinessProperties())

        val response = controller.readiness()

        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(HealthResponse("ok"), response.body)
    }

    @Test
    fun readinessReturnsUnavailableWhenActuatorThrows() {
        `when`(healthGroupProbe.status("readiness")).thenThrow(IllegalStateException())
        val controller = HealthController(healthGroupProbe, taskExecutor, readinessProperties())

        val response = controller.readiness()

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.statusCode)
        assertEquals(HealthResponse("unavailable"), response.body)
    }

    @Test
    fun readinessReturnsUnavailableWhenTheDeadlineExpires() {
        `when`(healthGroupProbe.status("readiness")).thenAnswer {
            Thread.sleep(200)
            Status.UP
        }
        val controller =
            HealthController(
                healthGroupProbe,
                taskExecutor,
                readinessProperties(Duration.ofMillis(10)),
            )

        val response = controller.readiness()

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.statusCode)
        assertEquals(HealthResponse("unavailable"), response.body)
    }

    @Test
    fun readinessCancelsTheProbeWhenTheDeadlineExpires() {
        val interrupted = CountDownLatch(1)
        Mockito.`when`(healthGroupProbe.status("readiness")).thenAnswer {
            try {
                CountDownLatch(1).await()
            } catch (_: InterruptedException) {
                interrupted.countDown()
            }
            Status.UP
        }
        val controller =
            HealthController(
                healthGroupProbe,
                taskExecutor,
                readinessProperties(Duration.ofMillis(10)),
            )

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, controller.readiness().statusCode)
        assertTrue(interrupted.await(1, TimeUnit.SECONDS))
    }

    private fun readinessProperties(timeout: Duration = Duration.ofSeconds(2)) =
        HealthReadinessProperties(timeout)
}
