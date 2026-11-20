package org.discordia.notifications.health

import org.discordia.notifications.config.PushTopology
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/** Reports whether the direct-message push listener is running with an active consumer. */
@Component("directMessagesListener")
@Profile("!migration")
class DirectMessagesListenerHealthIndicator(private val registry: RabbitListenerEndpointRegistry) :
    HealthIndicator {
    override fun health(): Health = registry.consuming(PushTopology.DIRECT_MESSAGES_LISTENER_ID)
}

/**
 * Reports whether the private-call push listener is consuming. Communications publishes its ringing
 * events with mandatory routing, so a stopped listener leaves them queued while calls ring
 * unannounced on hidden devices.
 */
@Component("privateCallsListener")
@Profile("!migration")
class PrivateCallsListenerHealthIndicator(private val registry: RabbitListenerEndpointRegistry) :
    HealthIndicator {
    override fun health(): Health = registry.consuming(PushTopology.PRIVATE_CALLS_LISTENER_ID)
}

/**
 * Reports whether the session-revocation listener is consuming. Readiness depends on it because a
 * stopped listener would let revoked sessions keep receiving push notices.
 */
@Component("sessionRevocationsListener")
@Profile("!migration")
class SessionRevocationsListenerHealthIndicator(
    private val registry: RabbitListenerEndpointRegistry
) : HealthIndicator {
    override fun health(): Health = registry.consuming(PushTopology.SESSION_REVOCATIONS_LISTENER_ID)
}

private fun RabbitListenerEndpointRegistry.consuming(id: String): Health =
    getListenerContainer(id).let { listener ->
        val healthy =
            listener is SimpleMessageListenerContainer &&
                listener.isRunning &&
                listener.isActive &&
                listener.activeConsumerCount > 0
        if (healthy) Health.up().build() else Health.down().build()
    }
