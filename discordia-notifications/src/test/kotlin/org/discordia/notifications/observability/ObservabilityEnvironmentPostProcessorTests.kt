package org.discordia.notifications.observability

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.boot.EnvironmentPostProcessor
import org.springframework.boot.SpringApplication
import org.springframework.core.io.support.SpringFactoriesLoader
import org.springframework.mock.env.MockEnvironment

class ObservabilityEnvironmentPostProcessorTests {

    @Test
    fun logLevelDefaultsToInfoAndAcceptsTheFourDocumentedNames() {
        assertEquals("INFO", derived().getProperty(LOG_LEVEL))
        assertEquals("INFO", derived("LOG_LEVEL" to " ").getProperty(LOG_LEVEL))
        assertEquals("DEBUG", derived("LOG_LEVEL" to "DEBUG").getProperty(LOG_LEVEL))
        assertEquals("INFO", derived("LOG_LEVEL" to "info").getProperty(LOG_LEVEL))
        assertEquals("WARN", derived("LOG_LEVEL" to "WARNING").getProperty(LOG_LEVEL))
        assertEquals("ERROR", derived("LOG_LEVEL" to "ERROR").getProperty(LOG_LEVEL))
    }

    @Test
    fun anUnknownLogLevelStopsTheStartupAndNamesTheAcceptedValues() {
        listOf("TRACE", "WARN", "verbose", "0").forEach { value ->
            val failure = assertFailsWith<IllegalStateException> { derived("LOG_LEVEL" to value) }

            assertEquals("LOG_LEVEL must be one of DEBUG, INFO, WARNING, ERROR", failure.message)
        }
    }

    @Test
    fun tracingIsOffUnlessATraceEndpointIsConfigured() {
        assertFalse(tracing())
        assertFalse(tracing("OTEL_EXPORTER_OTLP_ENDPOINT" to " "))
        assertFalse(tracing("OTEL_SERVICE_NAME" to "discordia-notifications"))
        assertFalse(tracing("OTEL_EXPORTER_OTLP_HEADERS" to "key=value"))

        assertTrue(tracing("OTEL_EXPORTER_OTLP_ENDPOINT" to "http://collector:4318"))
        assertTrue(tracing("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT" to "http://collector/v1/traces"))
        assertTrue(
            tracing(
                "management.opentelemetry.tracing.export.otlp.endpoint" to
                    "http://collector/v1/traces"
            )
        )
    }

    @Test
    fun theStandardKillSwitchKeepsTracingOffEvenWithAnEndpoint() {
        assertFalse(
            tracing(
                "OTEL_EXPORTER_OTLP_ENDPOINT" to "http://collector:4318",
                "OTEL_SDK_DISABLED" to "true",
            )
        )
        assertTrue(
            tracing(
                "OTEL_EXPORTER_OTLP_ENDPOINT" to "http://collector:4318",
                "OTEL_SDK_DISABLED" to "false",
            )
        )
    }

    @Test
    fun springBootLoadsThePostProcessorFromSpringFactories() {
        val registered =
            SpringFactoriesLoader.forDefaultResourceLocation(javaClass.classLoader).load(
                EnvironmentPostProcessor::class.java
            ) { _, _, _ ->
                // Spring Boot's own post-processors need arguments this test does not supply.
            }

        assertTrue(registered.any { it is ObservabilityEnvironmentPostProcessor })
    }

    private fun tracing(vararg settings: Pair<String, String>): Boolean =
        derived(*settings).getProperty(TRACING, Boolean::class.java)!!

    private fun derived(vararg settings: Pair<String, String>): MockEnvironment {
        val environment = MockEnvironment()
        settings.forEach { (name, value) -> environment.setProperty(name, value) }
        ObservabilityEnvironmentPostProcessor()
            .postProcessEnvironment(environment, SpringApplication())
        return environment
    }

    private companion object {
        private const val LOG_LEVEL = ObservabilityEnvironmentPostProcessor.LOG_LEVEL_PROPERTY
        private const val TRACING = ObservabilityEnvironmentPostProcessor.TRACING_ENABLED_PROPERTY
    }
}
