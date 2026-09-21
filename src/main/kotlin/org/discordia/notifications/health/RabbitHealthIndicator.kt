package org.discordia.notifications.health

import com.rabbitmq.client.ConnectionFactory
import javax.net.ssl.SSLContext
import org.discordia.notifications.config.RabbitProbeProperties
import org.springframework.boot.amqp.autoconfigure.RabbitProperties
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/**
 * Probes RabbitMQ by opening a bounded, authenticated connection with runtime broker settings.
 *
 * @property rabbitProperties broker address and credentials.
 * @property probeProperties connection and AMQP handshake timeouts.
 * @property connectionFactoryFactory factory seam used to create isolated probe clients.
 */
@Component("rabbit")
@Profile("!migration")
class RabbitHealthIndicator(
    private val rabbitProperties: RabbitProperties,
    private val probeProperties: RabbitProbeProperties,
    private val connectionFactoryFactory: () -> ConnectionFactory = { ConnectionFactory() },
) : HealthIndicator {

    /** Returns `UP` when a new broker connection opens successfully, otherwise `DOWN`. */
    override fun health(): Health =
        runCatching {
                val factory =
                    connectionFactoryFactory().apply {
                        host = rabbitProperties.determineHost()
                        port = rabbitProperties.determinePort()
                        username = rabbitProperties.determineUsername()
                        password = rabbitProperties.determinePassword()
                        virtualHost = rabbitProperties.determineVirtualHost()
                        setConnectionTimeout(probeProperties.connectionTimeout.toIntMillis())
                        setHandshakeTimeout(probeProperties.handshakeTimeout.toIntMillis())
                        configureTls(rabbitProperties)
                    }
                factory.newConnection().use { connection -> check(connection.isOpen) }
            }
            .fold(onSuccess = { Health.up().build() }, onFailure = { Health.down().build() })
}

/** Applies the runtime client's default-trust-store TLS and hostname-verification policy. */
private fun ConnectionFactory.configureTls(properties: RabbitProperties) {
    val ssl = properties.ssl
    if (!ssl.determineEnabled()) return

    useSslProtocol(SSLContext.getDefault())
    if (ssl.isVerifyHostname) {
        enableHostnameVerification()
    }
}

/** Converts a duration to the RabbitMQ client's positive, bounded millisecond representation. */
private fun java.time.Duration.toIntMillis(): Int =
    toMillis().coerceIn(1, Int.MAX_VALUE.toLong()).toInt()
