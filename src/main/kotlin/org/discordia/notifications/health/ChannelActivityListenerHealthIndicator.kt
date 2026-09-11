package org.discordia.notifications.health

import org.discordia.notifications.config.ChannelActivityTopology
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/**
 * Reports whether the channel-activity listener is running with at least one active consumer.
 *
 * @property listenerRegistry registry containing the configured Rabbit listener containers.
 */
@Component("channelActivityListener")
@Profile("!migration")
class ChannelActivityListenerHealthIndicator(
    private val listenerRegistry: RabbitListenerEndpointRegistry
) : HealthIndicator {
    /** Returns `UP` only while the expected listener container is active and consuming. */
    override fun health(): Health {
        val listener = listenerRegistry.getListenerContainer(ChannelActivityTopology.LISTENER_ID)
        val healthy =
            listener is SimpleMessageListenerContainer &&
                listener.isRunning &&
                listener.isActive &&
                listener.activeConsumerCount > 0

        return if (healthy) Health.up().build() else Health.down().build()
    }
}
