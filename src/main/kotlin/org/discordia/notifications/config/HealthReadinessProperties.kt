package org.discordia.notifications.config

import jakarta.validation.constraints.AssertTrue
import java.time.Duration
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

@ConfigurationProperties("discordia.health.readiness")
@Validated
data class HealthReadinessProperties(val timeout: Duration = Duration.ofSeconds(2)) {
    @AssertTrue(message = "Readiness timeout must be positive")
    fun hasPositiveTimeout(): Boolean = !timeout.isZero && !timeout.isNegative
}
