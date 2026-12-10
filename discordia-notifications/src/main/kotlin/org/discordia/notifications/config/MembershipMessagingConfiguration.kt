package org.discordia.notifications.config

import org.aopalliance.aop.Advice
import org.discordia.notifications.messaging.MembershipRetryPolicy
import org.discordia.notifications.messaging.UnreadCapacityRequeueRecoverer
import org.springframework.amqp.core.AcknowledgeMode
import org.springframework.amqp.core.Binding
import org.springframework.amqp.core.BindingBuilder
import org.springframework.amqp.core.DirectExchange
import org.springframework.amqp.core.Queue
import org.springframework.amqp.core.TopicExchange
import org.springframework.amqp.rabbit.annotation.EnableRabbit
import org.springframework.amqp.rabbit.config.RetryInterceptorBuilder
import org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory
import org.springframework.amqp.rabbit.connection.ConnectionFactory
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile

/** Stable RabbitMQ resource names for the membership projection. */
object MembershipTopology {
    /** Identifier of the Spring listener container used by readiness checks. */
    const val LISTENER_ID = "membershipListener"

    /** Shared topic exchange that receives domain events. */
    const val EVENTS_EXCHANGE = AmqpTopology.EVENTS_EXCHANGE

    /** Routing key for version 1 membership-changed events. */
    const val ROUTING_KEY = "servers.membership_changed.v1"

    /** Durable queue consumed by the membership projection. */
    const val QUEUE = "discordia.notifications.membership.v1"

    /** Shared direct exchange for failed event deliveries. */
    const val DEAD_LETTER_EXCHANGE = AmqpTopology.DEAD_LETTER_EXCHANGE

    /** Durable queue retaining failed membership messages. */
    const val DEAD_LETTER_QUEUE = "discordia.notifications.membership.v1.dlq"

    /** Routing key used to send failed messages to [DEAD_LETTER_QUEUE]. */
    const val DEAD_LETTER_ROUTING_KEY = "discordia.notifications.membership.v1.failed"
}

/** Membership AMQP topology and listener factory boundary. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@EnableRabbit
class MembershipMessagingConfiguration {
    /** Declares the durable membership queue with dead-letter routing. */
    @Bean
    fun membershipQueue(): Queue =
        Queue(
            MembershipTopology.QUEUE,
            true,
            false,
            false,
            mapOf(
                "x-dead-letter-exchange" to MembershipTopology.DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key" to MembershipTopology.DEAD_LETTER_ROUTING_KEY,
            ),
        )

    /** Binds the membership queue to membership-changed events. */
    @Bean
    fun membershipBinding(
        @Qualifier("membershipQueue") queue: Queue,
        @Qualifier("eventsExchange") exchange: TopicExchange,
    ): Binding = BindingBuilder.bind(queue).to(exchange).with(MembershipTopology.ROUTING_KEY)

    /** Declares the durable queue retaining failed membership messages. */
    @Bean
    fun membershipDeadLetterQueue(): Queue =
        Queue(MembershipTopology.DEAD_LETTER_QUEUE, true, false, false)

    /** Binds the membership dead-letter queue to its failed-delivery routing key. */
    @Bean
    fun membershipDeadLetterBinding(
        @Qualifier("membershipDeadLetterQueue") queue: Queue,
        @Qualifier("deadLetterExchange") exchange: DirectExchange,
    ): Binding =
        BindingBuilder.bind(queue).to(exchange).with(MembershipTopology.DEAD_LETTER_ROUTING_KEY)

    /** Creates the failure classifier and bounded retry schedule. */
    @Bean fun membershipRetryPolicy(): MembershipRetryPolicy = MembershipRetryPolicy()

    /** Creates stateless retry advice that dead-letters messages after final rejection. */
    @Bean
    fun membershipRetryInterceptor(policy: MembershipRetryPolicy): Advice =
        RetryInterceptorBuilder.stateless()
            .retryPolicy(policy.springRetryPolicy())
            .recoverer(UnreadCapacityRequeueRecoverer())
            .build()

    /**
     * Creates the membership listener container factory with automatic acknowledgements and bounded
     * retries.
     */
    @Bean
    fun membershipListenerContainerFactory(
        connectionFactory: ConnectionFactory,
        @Qualifier("membershipRetryInterceptor") retryInterceptor: Advice,
    ): SimpleRabbitListenerContainerFactory =
        SimpleRabbitListenerContainerFactory().also { factory ->
            factory.setConnectionFactory(connectionFactory)
            factory.setAcknowledgeMode(AcknowledgeMode.AUTO)
            factory.setDefaultRequeueRejected(false)
            factory.setMissingQueuesFatal(false)
            factory.setAdviceChain(retryInterceptor)
        }
}
