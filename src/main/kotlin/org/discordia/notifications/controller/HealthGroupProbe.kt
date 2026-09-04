package org.discordia.notifications.controller

import org.springframework.boot.health.actuate.endpoint.HealthEndpoint
import org.springframework.boot.health.contributor.Status
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

fun interface HealthGroupProbe {
    fun status(group: String): Status?
}

@Component
@Profile("!migration")
class ActuatorHealthGroupProbe(private val healthEndpoint: HealthEndpoint) : HealthGroupProbe {
    override fun status(group: String): Status? = healthEndpoint.healthForPath(group)?.status
}
