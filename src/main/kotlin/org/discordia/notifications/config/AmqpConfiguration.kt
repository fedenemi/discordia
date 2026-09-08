package org.discordia.notifications.config

import org.springframework.boot.amqp.autoconfigure.ConnectionFactoryCustomizer
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration

@Configuration(proxyBeanMethods = false)
class AmqpConfiguration {

    @Bean
    fun boundedRabbitConnectionFactoryCustomizer(
        properties: RabbitProbeProperties
    ): ConnectionFactoryCustomizer = ConnectionFactoryCustomizer { connectionFactory ->
        connectionFactory.setConnectionTimeout(properties.connectionTimeout.toIntMillis())
        connectionFactory.setHandshakeTimeout(properties.handshakeTimeout.toIntMillis())
    }
}

private fun java.time.Duration.toIntMillis(): Int =
    toMillis().coerceIn(1, Int.MAX_VALUE.toLong()).toInt()
