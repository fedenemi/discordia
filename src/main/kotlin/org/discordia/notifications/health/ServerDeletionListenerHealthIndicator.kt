package org.discordia.notifications.health

import org.discordia.notifications.config.ServerDeletionTopology
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/** Reports whether the durable server-deletion consumer is actively taking broker deliveries. */
@Component("serverDeletionListener")
@Profile("!migration")
class ServerDeletionListenerHealthIndicator(
    private val listenerRegistry: RabbitListenerEndpointRegistry
) : HealthIndicator {
    override fun health(): Health =
        listenerRegistry.getListenerContainer(ServerDeletionTopology.LISTENER_ID).let { listener ->
            val healthy =
                listener is SimpleMessageListenerContainer &&
                    listener.isRunning &&
                    listener.isActive &&
                    listener.activeConsumerCount > 0
            if (healthy) Health.up().build() else Health.down().build()
        }
}
