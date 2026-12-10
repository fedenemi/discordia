package org.discordia.notifications.config

import org.aopalliance.aop.Advice
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.messaging.ChannelDeletionRetryPolicy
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
import org.springframework.scheduling.annotation.EnableScheduling

/** Stable RabbitMQ resource names for channel-deletion requests. */
object ChannelDeletionTopology {
    /** Identifier used by readiness to verify that the deletion listener is consuming. */
    const val LISTENER_ID = "channelDeletionListener"

    /** Routing key for the version-one Servers channel-deleted event. */
    const val ROUTING_KEY = EventTypes.CHANNEL_DELETED

    /** Durable input queue for Servers channel-deleted events. */
    const val QUEUE = "discordia.notifications.channel-deletion.v1"

    /** Durable queue retaining malformed, conflicting, and exhausted requests. */
    const val DEAD_LETTER_QUEUE = "discordia.notifications.channel-deletion.v1.dlq"

    /** Routing key used by the shared dead-letter exchange. */
    const val DEAD_LETTER_ROUTING_KEY = "discordia.notifications.channel-deletion.v1.failed"
}

/** Declares the durable deletion topology, bounded retry listener, and scheduled cleanup worker. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@EnableRabbit
@EnableScheduling
class ChannelDeletionMessagingConfiguration {

    /** Declares the durable request queue with the existing failed-delivery routing pattern. */
    @Bean
    fun channelDeletionQueue(): Queue =
        Queue(
            ChannelDeletionTopology.QUEUE,
            true,
            false,
            false,
            mapOf(
                "x-dead-letter-exchange" to AmqpTopology.DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key" to ChannelDeletionTopology.DEAD_LETTER_ROUTING_KEY,
            ),
        )

    /** Binds only the agreed version-one Servers deletion contract. */
    @Bean
    fun channelDeletionBinding(
        @Qualifier("channelDeletionQueue") queue: Queue,
        @Qualifier("eventsExchange") exchange: TopicExchange,
    ): Binding = BindingBuilder.bind(queue).to(exchange).with(ChannelDeletionTopology.ROUTING_KEY)

    /** Declares the durable dead-letter queue for terminal deletion requests. */
    @Bean
    fun channelDeletionDeadLetterQueue(): Queue =
        Queue(ChannelDeletionTopology.DEAD_LETTER_QUEUE, true, false, false)

    /** Routes rejected deletion requests to their durable dead-letter queue. */
    @Bean
    fun channelDeletionDeadLetterBinding(
        @Qualifier("channelDeletionDeadLetterQueue") queue: Queue,
        @Qualifier("deadLetterExchange") exchange: DirectExchange,
    ): Binding =
        BindingBuilder.bind(queue)
            .to(exchange)
            .with(ChannelDeletionTopology.DEAD_LETTER_ROUTING_KEY)

    /** Creates the shared three-attempt exponential retry schedule for transient failures. */
    @Bean
    fun channelDeletionRetryPolicy(): ChannelDeletionRetryPolicy = ChannelDeletionRetryPolicy()

    /** Dead-letters permanent failures and transient failures after the bounded retry schedule. */
    @Bean
    fun channelDeletionRetryInterceptor(policy: ChannelDeletionRetryPolicy): Advice =
        RetryInterceptorBuilder.stateless()
            .retryPolicy(policy.springRetryPolicy())
            .recoverer(UnreadCapacityRequeueRecoverer())
            .build()

    /** Uses automatic broker acknowledgement only after the transactional fence handler returns. */
    @Bean
    fun channelDeletionListenerContainerFactory(
        connectionFactory: ConnectionFactory,
        @Qualifier("channelDeletionRetryInterceptor") retryInterceptor: Advice,
    ): SimpleRabbitListenerContainerFactory =
        SimpleRabbitListenerContainerFactory().also { factory ->
            factory.setConnectionFactory(connectionFactory)
            factory.setAcknowledgeMode(AcknowledgeMode.AUTO)
            factory.setDefaultRequeueRejected(false)
            factory.setMissingQueuesFatal(false)
            factory.setAdviceChain(retryInterceptor)
        }
}
