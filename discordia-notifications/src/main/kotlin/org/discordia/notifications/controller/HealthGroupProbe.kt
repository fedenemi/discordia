package org.discordia.notifications.controller

import org.springframework.boot.health.actuate.endpoint.HealthEndpoint
import org.springframework.boot.health.contributor.Status
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/** Narrow boundary for resolving the aggregate status of an Actuator health group. */
fun interface HealthGroupProbe {
    /** Returns the current aggregate [Status] for [group], or `null` when unavailable. */
    fun status(group: String): Status?
}

/** [HealthGroupProbe] backed by Spring Boot's [HealthEndpoint]. */
@Component
@Profile("!migration")
class ActuatorHealthGroupProbe(private val healthEndpoint: HealthEndpoint) : HealthGroupProbe {
    /** Resolves [group] through the Actuator health endpoint. */
    override fun status(group: String): Status? = healthEndpoint.healthForPath(group)?.status
}
