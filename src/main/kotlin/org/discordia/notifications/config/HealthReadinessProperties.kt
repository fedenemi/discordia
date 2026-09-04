package org.discordia.notifications.config

import java.time.Duration
import org.springframework.boot.context.properties.ConfigurationProperties

@ConfigurationProperties("discordia.health.readiness")
data class HealthReadinessProperties(val timeout: Duration = Duration.ofSeconds(2))
