package org.discordia.notifications.health

import kotlin.test.assertEquals
import org.discordia.notifications.config.ChannelActivityTopology
import org.junit.jupiter.api.Test
import org.mockito.BDDMockito.given
import org.mockito.Mockito.mock
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Status

class ChannelActivityListenerHealthIndicatorTests {

    @Test
    fun reportsHealthyForRunningListenerWithActiveConsumer() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        val container = runningContainer(activeConsumers = 1)
        given(registry.getListenerContainer(ChannelActivityTopology.LISTENER_ID))
            .willReturn(container)

        val health = ChannelActivityListenerHealthIndicator(registry).health()

        assertEquals(Status.UP, health.status)
    }

    @Test
    fun reportsUnavailableWhenListenerIsMissing() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        given(registry.getListenerContainer(ChannelActivityTopology.LISTENER_ID)).willReturn(null)

        val health = ChannelActivityListenerHealthIndicator(registry).health()

        assertEquals(Status.DOWN, health.status)
    }

    @Test
    fun reportsUnavailableWhenListenerIsStopped() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        val container = runningContainer(activeConsumers = 1, running = false)
        given(registry.getListenerContainer(ChannelActivityTopology.LISTENER_ID))
            .willReturn(container)

        val health = ChannelActivityListenerHealthIndicator(registry).health()

        assertEquals(Status.DOWN, health.status)
    }

    @Test
    fun reportsUnavailableWhenListenerHasNoActiveConsumer() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        val container = runningContainer(activeConsumers = 0)
        given(registry.getListenerContainer(ChannelActivityTopology.LISTENER_ID))
            .willReturn(container)

        val health = ChannelActivityListenerHealthIndicator(registry).health()

        assertEquals(Status.DOWN, health.status)
    }

    private fun runningContainer(
        activeConsumers: Int,
        running: Boolean = true,
    ): SimpleMessageListenerContainer =
        mock(SimpleMessageListenerContainer::class.java).also { container ->
            given(container.isRunning).willReturn(running)
            given(container.isActive).willReturn(running)
            given(container.activeConsumerCount).willReturn(activeConsumers)
        }
}
