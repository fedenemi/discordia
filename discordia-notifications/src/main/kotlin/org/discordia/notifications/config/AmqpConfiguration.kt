package org.discordia.notifications.config

import org.springframework.amqp.core.DirectExchange
import org.springframework.amqp.core.TopicExchange
import org.springframework.boot.amqp.autoconfigure.ConnectionFactoryCustomizer
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile

/** Names of broker resources shared by all Notifications event projections. */
object AmqpTopology {
    /** Durable topic exchange that carries domain events. */
    const val EVENTS_EXCHANGE = "discordia.events"

    /** Durable direct exchange that routes rejected event deliveries. */
    const val DEAD_LETTER_EXCHANGE = "discordia.dead-letter"
}

/** Applies bounded connection and handshake timeouts to the application's RabbitMQ client. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
class AmqpConfiguration {

    /** Declares the single durable topic exchange shared by Notifications consumers. */
    @Bean
    fun eventsExchange(): TopicExchange = TopicExchange(AmqpTopology.EVENTS_EXCHANGE, true, false)

    /** Declares the single durable direct exchange shared by Notifications dead letters. */
    @Bean
    fun deadLetterExchange(): DirectExchange =
        DirectExchange(AmqpTopology.DEAD_LETTER_EXCHANGE, true, false)

    /** Creates the customizer that transfers validated probe timeouts to RabbitMQ connections. */
    @Bean
    fun boundedRabbitConnectionFactoryCustomizer(
        properties: RabbitProbeProperties
    ): ConnectionFactoryCustomizer = ConnectionFactoryCustomizer { connectionFactory ->
        connectionFactory.setConnectionTimeout(properties.connectionTimeout.toIntMillis())
        connectionFactory.setHandshakeTimeout(properties.handshakeTimeout.toIntMillis())
    }
}

/** Converts a duration to RabbitMQ's positive, bounded millisecond representation. */
private fun java.time.Duration.toIntMillis(): Int =
    toMillis().coerceIn(1, Int.MAX_VALUE.toLong()).toInt()
