package org.discordia.notifications.health

import org.discordia.notifications.config.ChannelDeletionTopology
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/** Reports whether the durable channel-deletion consumer is active and taking broker deliveries. */
@Component("channelDeletionListener")
@Profile("!migration")
class ChannelDeletionListenerHealthIndicator(
    private val listenerRegistry: RabbitListenerEndpointRegistry
) : HealthIndicator {

    /** Returns `UP` only when the configured deletion listener has an active consumer. */
    override fun health(): Health =
        listenerRegistry.getListenerContainer(ChannelDeletionTopology.LISTENER_ID).let { listener ->
            val healthy =
                listener is SimpleMessageListenerContainer &&
                    listener.isRunning &&
                    listener.isActive &&
                    listener.activeConsumerCount > 0
            if (healthy) Health.up().build() else Health.down().build()
        }
}
