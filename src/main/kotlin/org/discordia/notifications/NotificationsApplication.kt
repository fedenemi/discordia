package org.discordia.notifications

import kotlin.system.exitProcess
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.config.HealthReadinessProperties
import org.discordia.notifications.config.RabbitProbeProperties
import org.discordia.notifications.config.SmtpProbeProperties
import org.springframework.boot.SpringApplication
import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.boot.runApplication
import org.springframework.core.env.Profiles

@SpringBootApplication
@EnableConfigurationProperties(
    DatabaseProperties::class,
    RabbitProbeProperties::class,
    SmtpProbeProperties::class,
    HealthReadinessProperties::class,
)
class NotificationsApplication

fun main(args: Array<String>) {
    val context = runApplication<NotificationsApplication>(*args)

    if (context.environment.acceptsProfiles(Profiles.of("migration"))) {
        exitProcess(SpringApplication.exit(context))
    }
}
