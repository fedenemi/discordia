package org.discordia.notifications.config

import org.springframework.boot.amqp.autoconfigure.ConnectionFactoryCustomizer
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration

/** Applies bounded connection and handshake timeouts to the application's RabbitMQ client. */
@Configuration(proxyBeanMethods = false)
class AmqpConfiguration {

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
