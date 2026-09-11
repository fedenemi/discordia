package org.discordia.notifications.health

import org.discordia.notifications.config.MembershipTopology
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/**
 * Reports whether the membership listener is running with at least one active consumer.
 *
 * @property listenerRegistry registry containing the configured Rabbit listener containers.
 */
@Component("membershipListener")
@Profile("!migration")
class MembershipListenerHealthIndicator(
    private val listenerRegistry: RabbitListenerEndpointRegistry
) : HealthIndicator {
    /** Returns `UP` only while the expected listener container is active and consuming. */
    override fun health(): Health =
        listenerRegistry.getListenerContainer(MembershipTopology.LISTENER_ID).let { listener ->
            val healthy =
                listener is SimpleMessageListenerContainer &&
                    listener.isRunning &&
                    listener.isActive &&
                    listener.activeConsumerCount > 0

            if (healthy) Health.up().build() else Health.down().build()
        }
}
