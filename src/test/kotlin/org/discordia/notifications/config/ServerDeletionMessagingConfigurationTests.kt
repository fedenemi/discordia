package org.discordia.notifications.config

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.context.annotation.AnnotationConfigApplicationContext

class ServerDeletionMessagingConfigurationTests {
    private val configuration = ServerDeletionMessagingConfiguration()

    @Test
    fun declaresExactDurableQueueNamesAndDeadLetterArguments() {
        val queue = configuration.serverDeletionQueue()
        val deadLetterQueue = configuration.serverDeletionDeadLetterQueue()

        assertEquals(ServerDeletionTopology.QUEUE, queue.name)
        assertTrue(queue.isDurable)
        assertFalse(queue.isExclusive)
        assertFalse(queue.isAutoDelete)
        assertEquals(AmqpTopology.DEAD_LETTER_EXCHANGE, queue.arguments["x-dead-letter-exchange"])
        assertEquals(
            ServerDeletionTopology.DEAD_LETTER_ROUTING_KEY,
            queue.arguments["x-dead-letter-routing-key"],
        )
        assertEquals(ServerDeletionTopology.DEAD_LETTER_QUEUE, deadLetterQueue.name)
        assertTrue(deadLetterQueue.isDurable)
    }

    @Test
    fun bindsTheCanonicalRequestAndFailedRoutingKeys() {
        val request =
            configuration.serverDeletionBinding(
                configuration.serverDeletionQueue(),
                AmqpConfiguration().eventsExchange(),
            )
        val failed =
            configuration.serverDeletionDeadLetterBinding(
                configuration.serverDeletionDeadLetterQueue(),
                AmqpConfiguration().deadLetterExchange(),
            )

        assertEquals(AmqpTopology.EVENTS_EXCHANGE, request.exchange)
        assertEquals(ServerDeletionTopology.ROUTING_KEY, request.routingKey)
        assertEquals(AmqpTopology.DEAD_LETTER_EXCHANGE, failed.exchange)
        assertEquals(ServerDeletionTopology.DEAD_LETTER_ROUTING_KEY, failed.routingKey)
    }

    @Test
    fun excludesAllServerDeletionMessagingBeansFromMigrationProfile() {
        val context = AnnotationConfigApplicationContext()
        try {
            context.environment.setActiveProfiles("migration")
            context.register(ServerDeletionMessagingConfiguration::class.java)
            context.refresh()

            assertTrue(context.beanDefinitionNames.none(::isServerDeletionBean))
        } finally {
            context.close()
        }
    }

    private fun isServerDeletionBean(name: String): Boolean =
        name in
            setOf(
                "serverDeletionQueue",
                "serverDeletionBinding",
                "serverDeletionDeadLetterQueue",
                "serverDeletionDeadLetterBinding",
                "serverDeletionRetryPolicy",
                "serverDeletionRetryInterceptor",
                "serverDeletionListenerContainerFactory",
            )
}
