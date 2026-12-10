package org.discordia.notifications

import kotlin.system.exitProcess
import org.discordia.notifications.config.ChannelReadProperties
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.config.GatewayServiceAuthProperties
import org.discordia.notifications.config.HealthReadinessProperties
import org.discordia.notifications.config.PushProperties
import org.discordia.notifications.config.RabbitProbeProperties
import org.discordia.notifications.config.RecoveryEmailProperties
import org.discordia.notifications.config.SmtpProbeProperties
import org.springframework.boot.SpringApplication
import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.boot.runApplication
import org.springframework.core.env.Profiles

/** Spring Boot entry configuration for the Discordia notifications service. */
@SpringBootApplication
@EnableConfigurationProperties(
    DatabaseProperties::class,
    ChannelReadProperties::class,
    RecoveryEmailProperties::class,
    RabbitProbeProperties::class,
    SmtpProbeProperties::class,
    HealthReadinessProperties::class,
    GatewayServiceAuthProperties::class,
    PushProperties::class,
)
class NotificationsApplication

/**
 * Starts the notifications service and exits after Flyway completes when the `migration` profile is
 * active.
 *
 * @param args command-line arguments passed to Spring Boot.
 */
fun main(args: Array<String>) {
    val context = runApplication<NotificationsApplication>(*args)

    if (context.environment.acceptsProfiles(Profiles.of("migration"))) {
        exitProcess(SpringApplication.exit(context))
    }
}
