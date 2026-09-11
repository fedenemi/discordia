package org.discordia.notifications.health

import kotlin.test.assertEquals
import org.discordia.notifications.config.MembershipTopology
import org.junit.jupiter.api.Test
import org.mockito.BDDMockito.given
import org.mockito.Mockito.mock
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Status

class MembershipListenerHealthIndicatorTests {

    @Test
    fun reportsHealthyForRunningListenerWithActiveConsumer() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        val container = listener(activeConsumers = 1)
        given(registry.getListenerContainer(MembershipTopology.LISTENER_ID)).willReturn(container)

        val health = MembershipListenerHealthIndicator(registry).health()

        assertEquals(Status.UP, health.status)
    }

    @Test
    fun reportsUnavailableWhenListenerIsMissing() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        given(registry.getListenerContainer(MembershipTopology.LISTENER_ID)).willReturn(null)

        val health = MembershipListenerHealthIndicator(registry).health()

        assertEquals(Status.DOWN, health.status)
    }

    @Test
    fun reportsUnavailableWhenListenerIsStopped() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        val container = listener(activeConsumers = 1, running = false)
        given(registry.getListenerContainer(MembershipTopology.LISTENER_ID)).willReturn(container)

        val health = MembershipListenerHealthIndicator(registry).health()

        assertEquals(Status.DOWN, health.status)
    }

    @Test
    fun reportsUnavailableWhenListenerHasNoActiveConsumer() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        val container = listener(activeConsumers = 0)
        given(registry.getListenerContainer(MembershipTopology.LISTENER_ID)).willReturn(container)

        val health = MembershipListenerHealthIndicator(registry).health()

        assertEquals(Status.DOWN, health.status)
    }

    private fun listener(
        activeConsumers: Int,
        running: Boolean = true,
    ): SimpleMessageListenerContainer =
        mock(SimpleMessageListenerContainer::class.java).also { container ->
            given(container.isRunning).willReturn(running)
            given(container.isActive).willReturn(running)
            given(container.activeConsumerCount).willReturn(activeConsumers)
        }
}
