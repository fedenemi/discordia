package org.discordia.notifications.config

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.amqp.core.DirectExchange
import org.springframework.amqp.core.TopicExchange
import org.springframework.context.annotation.AnnotationConfigApplicationContext

class AmqpConfigurationTests {

    private val configuration = AmqpConfiguration()

    @Test
    fun declaresTheSharedDurableExchangesOnce() {
        val eventsExchange = configuration.eventsExchange()
        val deadLetterExchange = configuration.deadLetterExchange()

        assertEquals(AmqpTopology.EVENTS_EXCHANGE, eventsExchange.name)
        assertEquals(TopicExchange::class, eventsExchange::class)
        assertTrue(eventsExchange.isDurable)
        assertFalse(eventsExchange.isAutoDelete)
        assertEquals(AmqpTopology.DEAD_LETTER_EXCHANGE, deadLetterExchange.name)
        assertEquals(DirectExchange::class, deadLetterExchange::class)
        assertTrue(deadLetterExchange.isDurable)
        assertFalse(deadLetterExchange.isAutoDelete)
    }

    @Test
    fun excludesSharedAmqpResourcesFromMigrationProfile() {
        val context = AnnotationConfigApplicationContext()
        try {
            context.environment.setActiveProfiles("migration")
            context.register(AmqpConfiguration::class.java)
            context.refresh()

            assertTrue(
                context.beanDefinitionNames.none {
                    it in setOf("eventsExchange", "deadLetterExchange")
                }
            )
        } finally {
            context.close()
        }
    }
}
