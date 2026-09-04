package org.discordia.notifications.controller

import java.time.Duration
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.autoconfigure.task.TaskExecutionAutoConfiguration
import org.springframework.boot.health.contributor.Status
import org.springframework.context.annotation.Profile
import org.springframework.core.task.AsyncTaskExecutor
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController

@RestController
@Profile("!migration")
class HealthController(
    private val healthGroupProbe: HealthGroupProbe,
    @Qualifier(TaskExecutionAutoConfiguration.APPLICATION_TASK_EXECUTOR_BEAN_NAME)
    private val healthProbeExecutor: AsyncTaskExecutor,
    @Value($$"${app.health.readiness-timeout:2s}")
    private val readinessTimeout: Duration,
) {

    @GetMapping("/livez")
    fun liveness(): ResponseEntity<HealthResponse> =
        runCatching { healthGroupProbe.status("liveness") }
            .fold(onSuccess = ::responseFor, onFailure = { unavailableResponse() })

    @GetMapping("/readyz")
    fun readiness(): ResponseEntity<HealthResponse> {
        val probe = healthProbeExecutor.submit<Status?> { healthGroupProbe.status("readiness") }

        return try {
            responseFor(
                probe.get(
                    readinessTimeout.toMillis(),
                    TimeUnit.MILLISECONDS,
                )
            )
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            unavailableResponse()
        } catch (_: ExecutionException) {
            unavailableResponse()
        } catch (_: TimeoutException) {
            unavailableResponse()
        } finally {
            if (!probe.isDone) {
                probe.cancel(true)
            }
        }
    }

    private fun responseFor(status: Status?): ResponseEntity<HealthResponse> =
        if (status == Status.UP) {
            ResponseEntity.ok(HealthResponse("ok"))
        } else {
            unavailableResponse()
        }

    private fun unavailableResponse(): ResponseEntity<HealthResponse> =
        ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(HealthResponse("unavailable"))
}

data class HealthResponse(val status: String)
