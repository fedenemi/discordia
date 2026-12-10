package org.discordia.notifications.observability

import org.springframework.boot.EnvironmentPostProcessor
import org.springframework.boot.SpringApplication
import org.springframework.core.Ordered
import org.springframework.core.env.ConfigurableEnvironment
import org.springframework.core.env.Environment
import org.springframework.core.env.MapPropertySource

/**
 * Derives the two observability switches `application.yaml` refers to, before logging starts:
 * - [LOG_LEVEL_PROPERTY]: the root log level from `LOG_LEVEL`. An unknown value stops the startup.
 * - [TRACING_ENABLED_PROPERTY]: whether an OTLP trace endpoint is configured. Without one the
 *   OpenTelemetry SDK, the exporter and every instrumentation stay off.
 *
 * Spring Boot itself maps the standard `OTEL_*` variables to its exporter and sampler properties;
 * this class only decides whether tracing runs at all.
 */
class ObservabilityEnvironmentPostProcessor : EnvironmentPostProcessor, Ordered {

    /** Runs after `application.yaml` and Spring Boot's own `OTEL_*` mapping are loaded. */
    override fun getOrder(): Int = Ordered.LOWEST_PRECEDENCE

    override fun postProcessEnvironment(
        environment: ConfigurableEnvironment,
        application: SpringApplication,
    ) {
        val derived =
            mapOf<String, Any>(
                LOG_LEVEL_PROPERTY to rootLogLevel(environment.getProperty(LOG_LEVEL_VARIABLE)),
                TRACING_ENABLED_PROPERTY to tracingRequested(environment),
            )
        environment.propertySources.addFirst(MapPropertySource(PROPERTY_SOURCE, derived))
    }

    companion object {
        const val LOG_LEVEL_PROPERTY = "discordia.observability.log-level"
        const val TRACING_ENABLED_PROPERTY = "discordia.observability.tracing-enabled"
        private const val PROPERTY_SOURCE = "discordiaObservability"
        private const val LOG_LEVEL_VARIABLE = "LOG_LEVEL"
        private const val SDK_DISABLED_VARIABLE = "OTEL_SDK_DISABLED"

        /** Logback's name for each accepted `LOG_LEVEL` value. */
        private val LOG_LEVELS =
            mapOf("DEBUG" to "DEBUG", "INFO" to "INFO", "WARNING" to "WARN", "ERROR" to "ERROR")

        /** The standard variables and the Spring Boot property that name the trace endpoint. */
        private val TRACE_ENDPOINT_SETTINGS =
            listOf(
                "OTEL_EXPORTER_OTLP_ENDPOINT",
                "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
                "management.opentelemetry.tracing.export.otlp.endpoint",
            )

        /** Returns the root level for [configured]; an unset or blank value means `INFO`. */
        internal fun rootLogLevel(configured: String?): String {
            if (configured.isNullOrBlank()) return "INFO"
            return LOG_LEVELS[configured.trim().uppercase()]
                ?: throw IllegalStateException(
                    "LOG_LEVEL must be one of ${LOG_LEVELS.keys.joinToString()}"
                )
        }

        /** Tracing runs only with a trace endpoint and without the standard SDK kill switch. */
        internal fun tracingRequested(environment: Environment): Boolean {
            val sdkDisabled = environment.getProperty(SDK_DISABLED_VARIABLE).toBoolean()
            return !sdkDisabled &&
                TRACE_ENDPOINT_SETTINGS.any { !environment.getProperty(it).isNullOrBlank() }
        }
    }
}
