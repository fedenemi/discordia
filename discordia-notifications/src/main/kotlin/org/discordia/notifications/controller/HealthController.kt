package org.discordia.notifications.controller

import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.discordia.notifications.config.HealthReadinessProperties
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.boot.autoconfigure.task.TaskExecutionAutoConfiguration
import org.springframework.boot.health.contributor.Status
import org.springframework.context.annotation.Profile
import org.springframework.core.task.AsyncTaskExecutor
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController

/** Exposes minimal Kubernetes-style liveness and readiness probes. */
@RestController
@Profile("!migration")
class HealthController(
    private val healthGroupProbe: HealthGroupProbe,
    @Qualifier(TaskExecutionAutoConfiguration.APPLICATION_TASK_EXECUTOR_BEAN_NAME)
    private val healthProbeExecutor: AsyncTaskExecutor,
    private val healthReadinessProperties: HealthReadinessProperties,
) {

    /**
     * Returns `200 {"status":"ok"}` when the Actuator liveness group is `UP`; otherwise returns
     * `503 {"status":"unavailable"}`.
     */
    @GetMapping("/livez")
    fun liveness(): ResponseEntity<HealthResponse> =
        runCatching { healthGroupProbe.status("liveness") }
            .fold(onSuccess = ::responseFor, onFailure = { unavailableResponse() })

    /**
     * Resolves readiness within the configured deadline.
     *
     * @return an OK response only when the readiness group is `UP`; failures and timeouts are
     *   reported as service unavailable.
     */
    @GetMapping("/readyz")
    fun readiness(): ResponseEntity<HealthResponse> {
        val probe = healthProbeExecutor.submit<Status?> { healthGroupProbe.status("readiness") }

        return try {
            val status =
                probe.get(healthReadinessProperties.timeout.toMillis(), TimeUnit.MILLISECONDS)
            responseFor(status)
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

    /** Maps an aggregate health [status] to the public probe response contract. */
    private fun responseFor(status: Status?): ResponseEntity<HealthResponse> =
        if (status == Status.UP) {
            ResponseEntity.ok(HealthResponse("ok"))
        } else {
            unavailableResponse()
        }

    /** Creates the sanitized service-unavailable probe response. */
    private fun unavailableResponse(): ResponseEntity<HealthResponse> =
        ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(HealthResponse("unavailable"))
}

/**
 * Minimal response body returned by liveness and readiness endpoints.
 *
 * @property status public status token: `ok` or `unavailable`.
 */
data class HealthResponse(val status: String)
