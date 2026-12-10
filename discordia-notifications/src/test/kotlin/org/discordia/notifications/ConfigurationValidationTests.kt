package org.discordia.notifications

import java.time.Duration
import javax.sql.DataSource
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.application.MarkChannelReadHandler
import org.discordia.notifications.application.NotificationHistoryStore
import org.discordia.notifications.application.NotificationMuteStore
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.config.ChannelReadConfiguration
import org.discordia.notifications.config.ChannelReadProperties
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.config.HealthReadinessProperties
import org.discordia.notifications.config.RabbitProbeProperties
import org.discordia.notifications.config.RecoveryEmailProperties
import org.discordia.notifications.config.ServerUnreadConfiguration
import org.discordia.notifications.config.SmtpProbeProperties
import org.discordia.notifications.controller.MarkChannelReadController
import org.discordia.notifications.integration.ProviderCallGuard
import org.discordia.notifications.observability.OutboundHttpTracing
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.springframework.boot.context.properties.ConfigurationPropertiesBindException
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.boot.test.context.runner.ApplicationContextRunner
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.json.JsonMapper

class ConfigurationValidationTests {

    private val runner =
        ApplicationContextRunner().withUserConfiguration(ValidationConfiguration::class.java)

    private val endpointRunner =
        ApplicationContextRunner()
            .withUserConfiguration(
                ValidationConfiguration::class.java,
                ChannelReadConfiguration::class.java,
                MarkChannelReadController::class.java,
            )
            .withBean(DataSource::class.java, { mock(DataSource::class.java) })
            .withBean(
                UnreadPublicationStore::class.java,
                { mock(UnreadPublicationStore::class.java) },
            )
            .withBean(ObjectMapper::class.java, { JsonMapper.builder().build() })
            .withBean(OutboundHttpTracing::class.java, { OutboundHttpTracing { it } })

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

    @Test
    fun channelReadMayRemainDisabledWithoutAProviderCredential() {
        runner.withPropertyValues("discordia.channel-read.enabled=false").run { context ->
            assertNull(context.startupFailure)
        }
    }

    @Test
    fun enabledChannelReadRequiresANonblankProviderCredential() {
        listOf("", "   ").forEach { credential ->
            assertBindingFailure(
                "discordia.channel-read.enabled=true",
                "discordia.channel-read.service-credential=$credential",
            )
        }
    }

    @Test
    fun unreadIsDisabledByDefaultAndCanBeEnabledWithoutMarkRead() {
        runner.run { context ->
            assertNull(context.startupFailure)
            val properties = context.getBean(ChannelReadProperties::class.java)
            assertFalse(unreadEnabled(properties), "unread traffic must be gated by default")
        }

        endpointRunner.withPropertyValues(*validEnabledUnreadProperties()).run { context ->
            assertNull(context.startupFailure)
            assertTrue(context.getBeansOfType(MarkChannelReadHandler::class.java).isEmpty())
            assertTrue(context.getBeansOfType(MarkChannelReadController::class.java).isEmpty())
            assertTrue(unreadEnabled(context.getBean(ChannelReadProperties::class.java)))
        }
    }

    @Test
    fun enabledUnreadRequiresANonblankProviderCredential() {
        listOf("", "   ").forEach { credential ->
            assertBindingFailure(
                "discordia.channel-read.enabled=false",
                "discordia.channel-read.unread-enabled=true",
                "discordia.channel-read.service-credential=$credential",
            )
        }
    }

    @Test
    fun unreadDeadlineMustBePositive() {
        listOf("0ms", "-1ms").forEach { value ->
            assertBindingFailure("discordia.channel-read.unread-deadline=$value")
        }
    }

    @Test
    fun serviceCredentialRejectsCarriageReturnsAndLineFeeds() {
        listOf("fixture\r", "fixture\n", "fixture\r\n").forEach { credential ->
            assertFalse(
                ChannelReadProperties(enabled = true, serviceCredential = credential)
                    .hasValidServiceCredential()
            )
        }
    }

    @Test
    fun rejectsMalformedAndNonHttpDependencyUrls() {
        listOf(
                "relative-host",
                "ftp://servers.example",
                "http://",
                "http://user@servers.example",
                "https://servers.example?query=1",
                "https://servers.example#fragment",
            )
            .forEach { value ->
                assertBindingFailure("discordia.channel-read.servers-base-url=$value")
                assertBindingFailure("discordia.channel-read.communications-base-url=$value")
            }
    }

    @Test
    fun rejectsInvalidProviderPaths() {
        listOf("relative", "//authority", "/path?query=1", "/path#fragment").forEach { value ->
            assertBindingFailure("discordia.channel-read.servers-access-path=$value")
            assertBindingFailure("discordia.channel-read.communications-sequence-path=$value")
        }
    }

    @Test
    fun rejectsNonpositiveChannelReadTimeoutsAndResponseLimits() {
        listOf(
                "discordia.channel-read.connect-timeout" to listOf("0ms", "-1ms"),
                "discordia.channel-read.response-timeout" to listOf("0ms", "-1ms"),
                "discordia.channel-read.max-response-bytes" to listOf("0", "-1"),
            )
            .forEach { (property, values) ->
                values.forEach { value -> assertBindingFailure("$property=$value") }
            }
    }

    @Test
    fun rejectsUnusableRetryAndCircuitBreakerSettings() {
        listOf(
                "discordia.channel-read.retry-max-attempts=0",
                "discordia.channel-read.retry-max-attempts=11",
                "discordia.channel-read.retry-initial-backoff=0ms",
                "discordia.channel-read.retry-initial-backoff=-1ms",
                // Below the default initial backoff of 100 ms.
                "discordia.channel-read.retry-max-backoff=50ms",
                "discordia.channel-read.breaker-failure-threshold=0",
                "discordia.channel-read.breaker-open-duration=0s",
                "discordia.channel-read.breaker-open-duration=-1s",
            )
            .forEach { setting -> assertBindingFailure(setting) }
    }

    @Test
    fun retryAndCircuitBreakerSettingsHaveDocumentedDefaults() {
        runner.run { context ->
            val properties = context.getBean(ChannelReadProperties::class.java)
            assertEquals(3, properties.retryMaxAttempts)
            assertEquals(Duration.ofMillis(100), properties.retryInitialBackoff)
            assertEquals(Duration.ofSeconds(1), properties.retryMaxBackoff)
            assertEquals(5, properties.breakerFailureThreshold)
            assertEquals(Duration.ofSeconds(10), properties.breakerOpenDuration)
        }
    }

    @Test
    fun bothWorkflowsShareOneServersGuardAndKeepCommunicationsSeparate() {
        endpointRunner
            .withUserConfiguration(ServerUnreadConfiguration::class.java)
            .withBean(
                NotificationHistoryStore::class.java,
                { mock(NotificationHistoryStore::class.java) },
            )
            .withBean(
                NotificationMuteStore::class.java,
                { mock(NotificationMuteStore::class.java) },
            )
            .withPropertyValues(
                *validEnabledChannelReadProperties(),
                "discordia.channel-read.unread-enabled=true",
            )
            .run { context ->
                assertNull(context.startupFailure)
                assertEquals(
                    setOf("serversProviderGuard", "communicationsProviderGuard"),
                    context.getBeansOfType(ProviderCallGuard::class.java).keys,
                )
            }
    }

    @Test
    fun rejectsAuthenticationHeaderNamesThatAreNotHttpTokens() {
        listOf(
                "",
                "X Service Auth",
                "X:Service-Auth",
                "X(Service)",
                "X@Service",
                "X,Service",
                "X/Service",
                "X[Service]",
                "X{Service}",
                "X?Service",
                "X\tService",
                "X\u0001Service",
            )
            .forEach { value ->
                assertBindingFailure("discordia.channel-read.service-auth-header=$value")
            }
    }

    @Test
    fun acceptsACompleteEnabledChannelReadConfiguration() {
        runner.withPropertyValues(*validEnabledChannelReadProperties()).run { context ->
            assertNull(context.startupFailure)
        }
    }

    @Test
    fun recoveryEmailMayRemainDisabledWithoutSecrets() {
        runner.withPropertyValues("discordia.recovery-email.enabled=false").run { context ->
            assertNull(context.startupFailure)
        }
    }

    @Test
    fun enabledRecoveryEmailRequiresSafeDeliveryAndKeySettings() {
        listOf(
                "discordia.recovery-email.from-address=" to validRecoveryProperties(),
                "discordia.recovery-email.from-address=Name <mail@example.com>" to
                    validRecoveryProperties(),
                "discordia.recovery-email.recovery-link-base-url=relative" to
                    validRecoveryProperties(),
                "discordia.recovery-email.recovery-link-base-url=https://user@app.example/reset" to
                    validRecoveryProperties(),
                "discordia.recovery-email.recovery-link-base-url=https://app.example/reset?x=1" to
                    validRecoveryProperties(),
                "discordia.recovery-email.envelope-key-id=" to validRecoveryProperties(),
                "discordia.recovery-email.envelope-key=short" to validRecoveryProperties(),
                "discordia.recovery-email.lease-duration=0s" to validRecoveryProperties(),
                "discordia.recovery-email.lease-duration=11m" to validRecoveryProperties(),
            )
            .forEach { (invalid, valid) ->
                assertBindingFailure(
                    *valid
                        .filterNot { it.substringBefore('=') == invalid.substringBefore('=') }
                        .toTypedArray(),
                    invalid,
                )
            }
    }

    @Test
    fun acceptsACompleteEnabledRecoveryEmailConfiguration() {
        runner.withPropertyValues(*validRecoveryProperties()).run { context ->
            assertNull(context.startupFailure)
        }
    }

    @Test
    fun channelReadEndpointIsAbsentWhileDisabledAndPresentWhenEnabled() {
        endpointRunner.withPropertyValues("discordia.channel-read.enabled=false").run { context ->
            assertTrue(context.getBeansOfType(MarkChannelReadHandler::class.java).isEmpty())
            assertTrue(context.getBeansOfType(MarkChannelReadController::class.java).isEmpty())
        }

        endpointRunner.withPropertyValues(*validEnabledChannelReadProperties()).run { context ->
            assertTrue(context.getBeansOfType(MarkChannelReadHandler::class.java).size == 1)
            assertTrue(context.getBeansOfType(MarkChannelReadController::class.java).size == 1)
        }
    }

    private fun assertBindingFailure(vararg properties: String) {
        runner.withPropertyValues(*properties).run { context ->
            val failure = assertNotNull(context.startupFailure, properties.joinToString())
            assertTrue(
                generateSequence(failure) { it.cause }
                    .any { it is ConfigurationPropertiesBindException },
                properties.joinToString(),
            )
        }
    }

    private fun validEnabledChannelReadProperties(): Array<String> =
        arrayOf(
            "discordia.channel-read.enabled=true",
            "discordia.channel-read.servers-base-url=https://servers.example",
            "discordia.channel-read.communications-base-url=https://communications.example",
            "discordia.channel-read.servers-access-path=/internal/channel-access",
            "discordia.channel-read.communications-sequence-path=/internal/committed-sequence",
            "discordia.channel-read.connect-timeout=100ms",
            "discordia.channel-read.response-timeout=200ms",
            "discordia.channel-read.service-auth-header=X-Service-Authorization",
            "discordia.channel-read.service-credential=fixture-secret",
            "discordia.channel-read.max-response-bytes=16384",
        )

    private fun validRecoveryProperties(): Array<String> =
        arrayOf(
            "discordia.recovery-email.enabled=true",
            "discordia.recovery-email.from-address=no-reply@discordia.local",
            "discordia.recovery-email.recovery-link-base-url=https://app.example/password-recovery",
            "discordia.recovery-email.envelope-key-id=recovery-key-v1",
            "discordia.recovery-email.envelope-key=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            "discordia.recovery-email.lease-duration=30s",
        )

    private fun validEnabledUnreadProperties(): Array<String> =
        arrayOf(
            "discordia.channel-read.enabled=false",
            "discordia.channel-read.unread-enabled=true",
            "discordia.channel-read.unread-deadline=4s",
            "discordia.channel-read.service-credential=fixture-secret",
        )

    /** Reflection keeps test source compilable before the new property exists. */
    private fun unreadEnabled(properties: ChannelReadProperties): Boolean =
        properties.javaClass.getMethod("getUnreadEnabled").invoke(properties) as Boolean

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
    ChannelReadProperties::class,
    RecoveryEmailProperties::class,
    DatabaseProperties::class,
    RabbitProbeProperties::class,
    SmtpProbeProperties::class,
    HealthReadinessProperties::class,
)
private class ValidationConfiguration
