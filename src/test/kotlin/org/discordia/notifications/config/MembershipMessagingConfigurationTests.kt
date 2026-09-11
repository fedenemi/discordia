package org.discordia.notifications.config

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.context.annotation.AnnotationConfigApplicationContext

class MembershipMessagingConfigurationTests {

    private val configuration = MembershipMessagingConfiguration()

    @Test
    fun declaresExactDurableQueueNames() {
        val membershipQueue = configuration.membershipQueue()
        val deadLetterQueue = configuration.membershipDeadLetterQueue()

        assertEquals(MembershipTopology.QUEUE, membershipQueue.name)
        assertTrue(membershipQueue.isDurable)
        assertFalse(membershipQueue.isExclusive)
        assertFalse(membershipQueue.isAutoDelete)

        assertEquals(MembershipTopology.DEAD_LETTER_QUEUE, deadLetterQueue.name)
        assertTrue(deadLetterQueue.isDurable)
        assertFalse(deadLetterQueue.isExclusive)
        assertFalse(deadLetterQueue.isAutoDelete)
    }

    @Test
    fun configuresExactDeadLetterArguments() {
        val arguments = configuration.membershipQueue().arguments

        assertEquals(MembershipTopology.DEAD_LETTER_EXCHANGE, arguments["x-dead-letter-exchange"])
        assertEquals(
            MembershipTopology.DEAD_LETTER_ROUTING_KEY,
            arguments["x-dead-letter-routing-key"],
        )
    }

    @Test
    fun bindsMainQueueWithMembershipChangedRoutingKey() {
        val binding =
            configuration.membershipBinding(
                configuration.membershipQueue(),
                AmqpConfiguration().eventsExchange(),
            )

        assertEquals(MembershipTopology.QUEUE, binding.destination)
        assertEquals(MembershipTopology.EVENTS_EXCHANGE, binding.exchange)
        assertEquals(MembershipTopology.ROUTING_KEY, binding.routingKey)
    }

    @Test
    fun bindsDeadLetterQueueWithFailedRoutingKey() {
        val binding =
            configuration.membershipDeadLetterBinding(
                configuration.membershipDeadLetterQueue(),
                AmqpConfiguration().deadLetterExchange(),
            )

        assertEquals(MembershipTopology.DEAD_LETTER_QUEUE, binding.destination)
        assertEquals(MembershipTopology.DEAD_LETTER_EXCHANGE, binding.exchange)
        assertEquals(MembershipTopology.DEAD_LETTER_ROUTING_KEY, binding.routingKey)
    }

    @Test
    fun usesTheDocumentedTopologyNames() {
        assertEquals("membershipListener", MembershipTopology.LISTENER_ID)
        assertEquals("discordia.events", MembershipTopology.EVENTS_EXCHANGE)
        assertEquals("servers.membership_changed.v1", MembershipTopology.ROUTING_KEY)
        assertEquals("discordia.notifications.membership.v1", MembershipTopology.QUEUE)
        assertEquals("discordia.dead-letter", MembershipTopology.DEAD_LETTER_EXCHANGE)
        assertEquals(
            "discordia.notifications.membership.v1.dlq",
            MembershipTopology.DEAD_LETTER_QUEUE,
        )
        assertEquals(
            "discordia.notifications.membership.v1.failed",
            MembershipTopology.DEAD_LETTER_ROUTING_KEY,
        )
    }

    @Test
    fun excludesMessagingConfigurationFromMigrationProfile() {
        val context = AnnotationConfigApplicationContext()
        try {
            context.environment.setActiveProfiles("migration")
            context.register(MembershipMessagingConfiguration::class.java)
            context.refresh()

            assertTrue(context.beanDefinitionNames.none(::isMessagingBean))
        } finally {
            context.close()
        }
    }

    private fun isMessagingBean(name: String): Boolean =
        name in
            setOf(
                "membershipQueue",
                "membershipBinding",
                "membershipDeadLetterQueue",
                "membershipDeadLetterBinding",
                "membershipRetryPolicy",
                "membershipRetryInterceptor",
                "membershipListenerContainerFactory",
            )
}
