package org.discordia.notifications.config

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.amqp.core.DirectExchange
import org.springframework.amqp.core.TopicExchange
import org.springframework.context.annotation.AnnotationConfigApplicationContext

class ChannelActivityMessagingConfigurationTests {

    private val configuration = ChannelActivityMessagingConfiguration()

    @Test
    fun declaresExactDurableExchangeAndQueueNames() {
        val eventsExchange = configuration.eventsExchange()
        val activityQueue = configuration.channelActivityQueue()
        val deadLetterExchange = configuration.deadLetterExchange()
        val deadLetterQueue = configuration.channelActivityDeadLetterQueue()

        assertEquals(ChannelActivityTopology.EVENTS_EXCHANGE, eventsExchange.name)
        assertEquals(TopicExchange::class, eventsExchange::class)
        assertTrue(eventsExchange.isDurable)
        assertFalse(eventsExchange.isAutoDelete)
        assertEquals(ChannelActivityTopology.QUEUE, activityQueue.name)
        assertTrue(activityQueue.isDurable)
        assertFalse(activityQueue.isExclusive)
        assertFalse(activityQueue.isAutoDelete)

        assertEquals(ChannelActivityTopology.DEAD_LETTER_EXCHANGE, deadLetterExchange.name)
        assertEquals(DirectExchange::class, deadLetterExchange::class)
        assertTrue(deadLetterExchange.isDurable)
        assertFalse(deadLetterExchange.isAutoDelete)
        assertEquals(ChannelActivityTopology.DEAD_LETTER_QUEUE, deadLetterQueue.name)
        assertTrue(deadLetterQueue.isDurable)
        assertFalse(deadLetterQueue.isExclusive)
        assertFalse(deadLetterQueue.isAutoDelete)
    }

    @Test
    fun configuresExactDeadLetterArguments() {
        val arguments = configuration.channelActivityQueue().arguments

        assertEquals(
            ChannelActivityTopology.DEAD_LETTER_EXCHANGE,
            arguments["x-dead-letter-exchange"],
        )
        assertEquals(
            ChannelActivityTopology.DEAD_LETTER_ROUTING_KEY,
            arguments["x-dead-letter-routing-key"],
        )
    }

    @Test
    fun bindsMainQueueWithMessageCreatedRoutingKey() {
        val queue = configuration.channelActivityQueue()
        val exchange = configuration.eventsExchange()

        val binding = configuration.channelActivityBinding(queue, exchange)

        assertEquals(ChannelActivityTopology.QUEUE, binding.destination)
        assertEquals(ChannelActivityTopology.EVENTS_EXCHANGE, binding.exchange)
        assertEquals(ChannelActivityTopology.ROUTING_KEY, binding.routingKey)
    }

    @Test
    fun bindsDeadLetterQueueWithFailedRoutingKey() {
        val queue = configuration.channelActivityDeadLetterQueue()
        val exchange = configuration.deadLetterExchange()

        val binding = configuration.channelActivityDeadLetterBinding(queue, exchange)

        assertEquals(ChannelActivityTopology.DEAD_LETTER_QUEUE, binding.destination)
        assertEquals(ChannelActivityTopology.DEAD_LETTER_EXCHANGE, binding.exchange)
        assertEquals(ChannelActivityTopology.DEAD_LETTER_ROUTING_KEY, binding.routingKey)
    }

    @Test
    fun excludesMessagingConfigurationFromMigrationProfile() {
        val context = AnnotationConfigApplicationContext()
        try {
            context.environment.setActiveProfiles("migration")
            context.register(ChannelActivityMessagingConfiguration::class.java)
            context.refresh()

            assertTrue(context.beanDefinitionNames.none(::isMessagingBean))
        } finally {
            context.close()
        }
    }

    private fun isMessagingBean(name: String): Boolean =
        name in
            setOf(
                "eventsExchange",
                "channelActivityQueue",
                "channelActivityBinding",
                "deadLetterExchange",
                "channelActivityDeadLetterQueue",
                "channelActivityDeadLetterBinding",
            )
}
