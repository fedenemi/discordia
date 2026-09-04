package org.discordia.notifications.controller

import java.time.Duration
import java.util.concurrent.Executors
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertEquals
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.springframework.boot.health.contributor.Status
import org.springframework.boot.webmvc.autoconfigure.WebMvcProperties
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
        val controller = HealthController(healthGroupProbe, taskExecutor, webMvcProperties())

        val response = controller.liveness()

        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(HealthResponse("ok"), response.body)
        verify(healthGroupProbe).status("liveness")
    }

    @Test
    fun readinessReturnsUnavailableForDownHealth() {
        `when`(healthGroupProbe.status("readiness")).thenReturn(Status.DOWN)
        val controller = HealthController(healthGroupProbe, taskExecutor, webMvcProperties())

        val response = controller.readiness()

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.statusCode)
        assertEquals(HealthResponse("unavailable"), response.body)
    }

    @Test
    fun readinessReturnsOkForUpHealth() {
        `when`(healthGroupProbe.status("readiness")).thenReturn(Status.UP)
        val controller = HealthController(healthGroupProbe, taskExecutor, webMvcProperties())

        val response = controller.readiness()

        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(HealthResponse("ok"), response.body)
    }

    @Test
    fun readinessReturnsUnavailableWhenActuatorThrows() {
        `when`(healthGroupProbe.status("readiness")).thenThrow(IllegalStateException())
        val controller = HealthController(healthGroupProbe, taskExecutor, webMvcProperties())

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
                webMvcProperties(Duration.ofMillis(10)),
            )

        val response = controller.readiness()

        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, response.statusCode)
        assertEquals(HealthResponse("unavailable"), response.body)
    }

    private fun webMvcProperties(timeout: Duration = Duration.ofSeconds(2)) =
        WebMvcProperties().also { it.async.requestTimeout = timeout }
}
