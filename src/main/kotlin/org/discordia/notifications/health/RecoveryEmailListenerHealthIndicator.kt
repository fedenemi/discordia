package org.discordia.notifications.health

import org.discordia.notifications.config.RecoveryEmailProperties
import org.discordia.notifications.config.RecoveryEmailTopology
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/** Requires an active recovery consumer whenever recovery-email delivery is enabled. */
@Component("recoveryEmailListener")
@Profile("!migration")
class RecoveryEmailListenerHealthIndicator(
    private val properties: RecoveryEmailProperties,
    private val listenerRegistry: RabbitListenerEndpointRegistry,
) : HealthIndicator {

    /** Reports disabled delivery as ready and enabled delivery only with an active consumer. */
    override fun health(): Health {
        if (!properties.enabled) return Health.up().build()

        val listener = listenerRegistry.getListenerContainer(RecoveryEmailTopology.LISTENER_ID)
        val healthy =
            listener is SimpleMessageListenerContainer &&
                listener.isRunning &&
                listener.isActive &&
                listener.activeConsumerCount > 0
        return if (healthy) Health.up().build() else Health.down().build()
    }
}
