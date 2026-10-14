package org.discordia.notifications.config

import org.aopalliance.aop.Advice
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.messaging.ServerDeletionRetryPolicy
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

/** Stable RabbitMQ resource names for terminal server-deletion requests. */
object ServerDeletionTopology {
    const val LISTENER_ID = "serverDeletionListener"
    const val ROUTING_KEY = EventTypes.SERVER_DELETED
    const val QUEUE = "discordia.notifications.server-deletion.v1"
    const val DEAD_LETTER_QUEUE = "discordia.notifications.server-deletion.v1.dlq"
    const val DEAD_LETTER_ROUTING_KEY = "discordia.notifications.server-deletion.v1.failed"
}

/** Declares the durable server-deletion queue, DLQ, bounded retry, and listener factory. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@EnableRabbit
@EnableScheduling
class ServerDeletionMessagingConfiguration {
    @Bean
    fun serverDeletionQueue(): Queue =
        Queue(
            ServerDeletionTopology.QUEUE,
            true,
            false,
            false,
            mapOf(
                "x-dead-letter-exchange" to AmqpTopology.DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key" to ServerDeletionTopology.DEAD_LETTER_ROUTING_KEY,
            ),
        )

    @Bean
    fun serverDeletionBinding(
        @Qualifier("serverDeletionQueue") queue: Queue,
        @Qualifier("eventsExchange") exchange: TopicExchange,
    ): Binding = BindingBuilder.bind(queue).to(exchange).with(ServerDeletionTopology.ROUTING_KEY)

    @Bean
    fun serverDeletionDeadLetterQueue(): Queue =
        Queue(ServerDeletionTopology.DEAD_LETTER_QUEUE, true, false, false)

    @Bean
    fun serverDeletionDeadLetterBinding(
        @Qualifier("serverDeletionDeadLetterQueue") queue: Queue,
        @Qualifier("deadLetterExchange") exchange: DirectExchange,
    ): Binding =
        BindingBuilder.bind(queue).to(exchange).with(ServerDeletionTopology.DEAD_LETTER_ROUTING_KEY)

    @Bean fun serverDeletionRetryPolicy(): ServerDeletionRetryPolicy = ServerDeletionRetryPolicy()

    @Bean
    fun serverDeletionRetryInterceptor(policy: ServerDeletionRetryPolicy): Advice =
        RetryInterceptorBuilder.stateless()
            .retryPolicy(policy.springRetryPolicy())
            .recoverer(UnreadCapacityRequeueRecoverer())
            .build()

    @Bean
    fun serverDeletionListenerContainerFactory(
        connectionFactory: ConnectionFactory,
        @Qualifier("serverDeletionRetryInterceptor") retryInterceptor: Advice,
    ): SimpleRabbitListenerContainerFactory =
        SimpleRabbitListenerContainerFactory().also { factory ->
            factory.setConnectionFactory(connectionFactory)
            factory.setAcknowledgeMode(AcknowledgeMode.AUTO)
            factory.setDefaultRequeueRejected(false)
            factory.setMissingQueuesFatal(false)
            factory.setAdviceChain(retryInterceptor)
        }
}
