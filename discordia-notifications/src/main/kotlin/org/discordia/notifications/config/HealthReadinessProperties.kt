package org.discordia.notifications.config

import jakarta.validation.constraints.AssertTrue
import java.time.Duration
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

/**
 * Timeout applied by the HTTP readiness endpoint.
 *
 * @property timeout maximum time to wait for the Actuator readiness group.
 */
@ConfigurationProperties("discordia.health.readiness")
@Validated
data class HealthReadinessProperties(val timeout: Duration = Duration.ofSeconds(2)) {
    /** Returns whether [timeout] is strictly positive. */
    @AssertTrue(message = "Readiness timeout must be positive")
    fun hasPositiveTimeout(): Boolean = !timeout.isZero && !timeout.isNegative
}
