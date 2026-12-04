package org.discordia.notifications.observability

import io.micrometer.core.instrument.MeterRegistry
import io.micrometer.java11.instrument.binder.jdk.MicrometerHttpClient
import io.micrometer.observation.ObservationRegistry
import io.micrometer.tracing.Tracer
import java.net.http.HttpClient
import org.springframework.beans.factory.ObjectProvider
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.amqp.autoconfigure.RabbitTemplateCustomizer
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.core.env.Environment

/** Adds tracing to a client that calls another Discordia service; a no-op while tracing is off. */
fun interface OutboundHttpTracing {
    fun instrument(client: HttpClient): HttpClient
}

/**
 * Wires request correlation into RabbitMQ and, only when tracing runs, the instrumentations that
 * Spring Boot does not switch on by itself: the provider HTTP client and listener deliveries.
 * Inbound HTTP, JDBC and publishing are switched by properties in `application.yaml`.
 */
@Configuration(proxyBeanMethods = false)
class ObservabilityConfiguration {

    /** Carries the bound request id on every message the shared template publishes. */
    @Bean
    fun correlationIdRabbitTemplateCustomizer(): RabbitTemplateCustomizer =
        RabbitTemplateCustomizer { template ->
            template.addBeforePublishPostProcessors(CorrelationIdMessagePostProcessor())
        }

    /**
     * Replaces the tracer of Spring Boot's disabled SDK, which would still create spans and put the
     * ids of traces that are exported nowhere into every log line.
     */
    @Bean
    @ConditionalOnProperty(
        name = [ObservabilityEnvironmentPostProcessor.TRACING_ENABLED_PROPERTY],
        havingValue = "false",
        matchIfMissing = true,
    )
    fun disabledTracer(): Tracer = Tracer.NOOP

    /** Returns the client unchanged unless tracing runs; then each call becomes a client span. */
    @Bean
    fun outboundHttpTracing(
        @Value(TRACING_ENABLED) tracingEnabled: Boolean,
        observations: ObjectProvider<ObservationRegistry>,
        meters: ObjectProvider<MeterRegistry>,
    ): OutboundHttpTracing =
        if (!tracingEnabled) {
            OutboundHttpTracing { it }
        } else {
            OutboundHttpTracing { client ->
                MicrometerHttpClient.instrumentationBuilder(client, meters.getObject())
                    .observationRegistry(observations.getObject())
                    .build()
            }
        }

    companion object {
        private const val TRACING_ENABLED =
            "\${${ObservabilityEnvironmentPostProcessor.TRACING_ENABLED_PROPERTY}:false}"

        /** Static so the post-processor exists before any listener container factory. */
        @Bean
        @JvmStatic
        fun rabbitListenerObservabilityPostProcessor(
            environment: Environment
        ): RabbitListenerObservabilityPostProcessor =
            RabbitListenerObservabilityPostProcessor(
                environment.getProperty(
                    ObservabilityEnvironmentPostProcessor.TRACING_ENABLED_PROPERTY,
                    Boolean::class.java,
                    false,
                )
            )
    }
}
