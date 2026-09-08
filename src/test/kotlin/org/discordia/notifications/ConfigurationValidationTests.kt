package org.discordia.notifications

import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.config.HealthReadinessProperties
import org.discordia.notifications.config.RabbitProbeProperties
import org.discordia.notifications.config.SmtpProbeProperties
import org.junit.jupiter.api.Test
import org.springframework.boot.context.properties.ConfigurationPropertiesBindException
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.boot.test.context.runner.ApplicationContextRunner

class ConfigurationValidationTests {

    private val runner =
        ApplicationContextRunner().withUserConfiguration(ValidationConfiguration::class.java)

    @Test
    fun rejectsZeroAndNegativeValuesForEveryTimeoutAndPoolSetting() {
        invalidSettings.forEach { (property, zero, negative) ->
            listOf(zero, negative).forEach { value ->
                runner.withPropertyValues("$property=$value").run { context ->
                    val failure = context.startupFailure
                    assertNotNull(failure, "$property=$value should fail validation")
                    assertTrue(
                        failure is ConfigurationPropertiesBindException,
                        "$property=$value should fail during configuration binding",
                    )
                }
            }
        }
    }

    private data class InvalidSetting(val property: String, val zero: String, val negative: String)

    private companion object {
        val invalidSettings =
            listOf(
                InvalidSetting("discordia.database.connect-timeout", "0s", "-1s"),
                InvalidSetting("discordia.database.socket-timeout", "0s", "-1s"),
                InvalidSetting("discordia.database.pool-connection-timeout", "0ms", "-1ms"),
                InvalidSetting("discordia.database.pool-validation-timeout", "0ms", "-1ms"),
                InvalidSetting("discordia.database.pool-max-size", "0", "-1"),
                InvalidSetting("discordia.probes.rabbitmq.connection-timeout", "0s", "-1s"),
                InvalidSetting("discordia.probes.rabbitmq.handshake-timeout", "0s", "-1s"),
                InvalidSetting("discordia.probes.smtp.connection-timeout", "0ms", "-1ms"),
                InvalidSetting("discordia.probes.smtp.read-timeout", "0ms", "-1ms"),
                InvalidSetting("discordia.probes.smtp.write-timeout", "0ms", "-1ms"),
                InvalidSetting("discordia.health.readiness.timeout", "0s", "-1s"),
            )
    }
}

@TestConfiguration(proxyBeanMethods = false)
@EnableConfigurationProperties(
    DatabaseProperties::class,
    RabbitProbeProperties::class,
    SmtpProbeProperties::class,
    HealthReadinessProperties::class,
)
private class ValidationConfiguration
