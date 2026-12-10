package org.discordia.notifications

import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import org.discordia.notifications.config.MigrationConfiguration
import org.discordia.notifications.config.MigrationProperties
import org.junit.jupiter.api.Test
import org.springframework.boot.context.properties.ConfigurationPropertiesBindException
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer
import org.springframework.boot.test.context.runner.ApplicationContextRunner

class MigrationConfigurationTests {

    private val runner =
        ApplicationContextRunner().withUserConfiguration(MigrationConfiguration::class.java)

    private val fullRunner =
        ApplicationContextRunner()
            .withInitializer(ConfigDataApplicationContextInitializer())
            .withUserConfiguration(NotificationsApplication::class.java)

    @Test
    fun requiresANonBlankRuntimeRoleInTheMigrationProfile() {
        runner
            .withPropertyValues(
                "spring.profiles.active=migration",
                "discordia.migration.runtime-role=",
            )
            .run { context ->
                val failure = assertNotNull(context.startupFailure)
                assertTrue(failure.containsConfigurationBindingFailure())
            }
    }

    @Test
    fun bindsTheValidatedRuntimeRoleOnlyInTheMigrationProfile() {
        runner
            .withPropertyValues(
                "spring.profiles.active=migration",
                "discordia.migration.runtime-role=discordia_notifications_app",
            )
            .run { context ->
                assertEquals(
                    "discordia_notifications_app",
                    context.getBean(MigrationProperties::class.java).runtimeRole,
                )
            }
    }

    @Test
    fun rejectsAnAbsentDatabaseRuntimeRoleInAFullMigrationContext() {
        fullRunner
            .withPropertyValues(
                "spring.profiles.active=migration",
                "spring.flyway.enabled=false",
                "spring.main.web-application-type=none",
                "DATABASE_HOST=localhost",
                "DATABASE_PORT=5432",
                "DATABASE_NAME=discordia_notifications_test",
                "DATABASE_MIGRATION_USER=notifications_migration",
                "DATABASE_MIGRATION_PASSWORD=migration-password",
            )
            .run { context ->
                val failure = assertNotNull(context.startupFailure)
                assertTrue(failure.containsConfigurationBindingFailure())
            }
    }

    private fun Throwable.containsConfigurationBindingFailure(): Boolean =
        generateSequence(this) { it.cause }.any { it is ConfigurationPropertiesBindException }
}
