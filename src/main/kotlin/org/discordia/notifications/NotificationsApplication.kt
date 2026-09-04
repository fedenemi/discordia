package org.discordia.notifications

import kotlin.system.exitProcess
import org.springframework.boot.SpringApplication
import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.boot.context.properties.ConfigurationPropertiesScan
import org.springframework.boot.runApplication
import org.springframework.core.env.Profiles

@SpringBootApplication
@ConfigurationPropertiesScan
class NotificationsApplication

fun main(args: Array<String>) {
    val context = runApplication<NotificationsApplication>(*args)

    if (context.environment.acceptsProfiles(Profiles.of("migration"))) {
        exitProcess(SpringApplication.exit(context))
    }
}
