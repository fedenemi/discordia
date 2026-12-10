package org.discordia.notifications.health

import kotlin.test.assertEquals
import org.discordia.notifications.config.RecoveryEmailProperties
import org.discordia.notifications.config.RecoveryEmailTopology
import org.junit.jupiter.api.Test
import org.mockito.BDDMockito.given
import org.mockito.Mockito.mock
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.health.contributor.Status

class RecoveryEmailListenerHealthIndicatorTests {

    @Test
    fun disabledDeliveryDoesNotRequireAConsumer() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)

        val health =
            RecoveryEmailListenerHealthIndicator(RecoveryEmailProperties(enabled = false), registry)
                .health()

        assertEquals(Status.UP, health.status)
    }

    @Test
    fun enabledDeliveryRequiresARunningActiveConsumer() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        val container = mock(SimpleMessageListenerContainer::class.java)
        given(registry.getListenerContainer(RecoveryEmailTopology.LISTENER_ID))
            .willReturn(container)
        given(container.isRunning).willReturn(true)
        given(container.isActive).willReturn(true)
        given(container.activeConsumerCount).willReturn(1)

        val health =
            RecoveryEmailListenerHealthIndicator(RecoveryEmailProperties(enabled = true), registry)
                .health()

        assertEquals(Status.UP, health.status)
    }

    @Test
    fun enabledDeliveryIsUnavailableWithoutAConsumer() {
        val registry = mock(RabbitListenerEndpointRegistry::class.java)
        given(registry.getListenerContainer(RecoveryEmailTopology.LISTENER_ID)).willReturn(null)

        val health =
            RecoveryEmailListenerHealthIndicator(RecoveryEmailProperties(enabled = true), registry)
                .health()

        assertEquals(Status.DOWN, health.status)
    }
}
