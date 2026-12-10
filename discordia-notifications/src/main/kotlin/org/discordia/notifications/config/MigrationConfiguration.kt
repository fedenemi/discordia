package org.discordia.notifications.config

import org.flywaydb.core.api.configuration.FluentConfiguration
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.boot.flyway.autoconfigure.FlywayConfigurationCustomizer
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile

/** Flyway-only configuration activated by the `migration` profile. */
@Configuration(proxyBeanMethods = false)
@Profile("migration")
@EnableConfigurationProperties(MigrationProperties::class)
class MigrationConfiguration {

    /** Supplies the validated runtime database role to Flyway migration placeholders. */
    @Bean
    fun runtimeRoleFlywayCustomizer(
        properties: MigrationProperties
    ): FlywayConfigurationCustomizer =
        FlywayConfigurationCustomizer { configuration: FluentConfiguration ->
            configuration.placeholders(mapOf("runtime_role" to properties.runtimeRole))
        }
}
