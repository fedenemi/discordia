package org.discordia.testconfig

import org.discordia.notifications.controller.HealthGroupProbe
import org.discordia.notifications.health.RabbitHealthIndicator
import org.discordia.notifications.health.SchemaHealthIndicator
import org.discordia.notifications.health.SmtpHealthIndicator
import org.springframework.boot.health.contributor.Status
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Primary

@TestConfiguration(proxyBeanMethods = false)
class ReadinessFailureTestConfiguration {

    @Bean
    @Primary
    fun dependencyHealthGroupProbe(
        schema: SchemaHealthIndicator,
        rabbit: RabbitHealthIndicator,
        mail: SmtpHealthIndicator,
    ): HealthGroupProbe = HealthGroupProbe { group ->
        when (group) {
            "liveness" -> Status.UP
            "readiness" ->
                if (
                    listOf(schema.health(), rabbit.health(), mail.health()).all {
                        it.status == Status.UP
                    }
                ) {
                    Status.UP
                } else {
                    Status.DOWN
                }
            else -> Status.UNKNOWN
        }
    }
}
