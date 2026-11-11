package org.discordia.notifications.config

import org.aopalliance.aop.Advice
import org.discordia.notifications.messaging.ChannelActivityRetryPolicy
import org.discordia.notifications.messaging.UnreadCapacityRequeueRecoverer
import org.springframework.amqp.core.AcknowledgeMode
import org.springframework.amqp.core.Binding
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

/** Stable RabbitMQ resource names for the message-mentions projection. */
object MessageMentionsTopology {
    /** Identifier of the Spring listener container used by readiness checks. */
    const val LISTENER_ID = "messageMentionsListener"

    /** Shared topic exchange that receives domain events. */
    const val EVENTS_EXCHANGE = AmqpTopology.EVENTS_EXCHANGE

    /** Routing key for version 1 message-mentions-created events. */
    const val ROUTING_KEY = "communications.message_mentions_created.v1"

    /** Durable queue consumed by the message-mentions projection. */
    const val QUEUE = "discordia.notifications.message-mentions.v1"

    /** Direct exchange for messages that exhaust retries or must not be retried. */
    const val DEAD_LETTER_EXCHANGE = AmqpTopology.DEAD_LETTER_EXCHANGE

    /** Durable queue retaining failed message-mentions messages. */
    const val DEAD_LETTER_QUEUE = "discordia.notifications.message-mentions.v1.dlq"

    /** Routing key used to send failed messages to [DEAD_LETTER_QUEUE]. */
    const val DEAD_LETTER_ROUTING_KEY = "discordia.notifications.message-mentions.v1.failed"
}

/** Declares the message-mentions AMQP topology, retry advice, and listener container. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@EnableRabbit
class MessageMentionsMessagingConfiguration {
    /** Declares the durable message-mentions queue with dead-letter routing. */
    @Bean
    fun messageMentionsQueue(): Queue =
        Queue(
            MessageMentionsTopology.QUEUE,
            true,
            false,
            false,
            mapOf(
                "x-dead-letter-exchange" to MessageMentionsTopology.DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key" to MessageMentionsTopology.DEAD_LETTER_ROUTING_KEY,
            ),
        )

    /** Binds the message-mentions queue to message-mentions-created events. */
    @Bean
    fun messageMentionsBinding(
        messageMentionsQueue: Queue,
        @Qualifier("eventsExchange") eventsExchange: TopicExchange,
    ): Binding =
        org.springframework.amqp.core.BindingBuilder.bind(messageMentionsQueue)
            .to(eventsExchange)
            .with(MessageMentionsTopology.ROUTING_KEY)

    /** Declares the durable queue that retains failed message-mentions messages. */
    @Bean
    fun messageMentionsDeadLetterQueue(): Queue =
        Queue(MessageMentionsTopology.DEAD_LETTER_QUEUE, true, false, false)

    /** Binds the dead-letter queue to failed message-mentions deliveries. */
    @Bean
    fun messageMentionsDeadLetterBinding(
        messageMentionsDeadLetterQueue: Queue,
        @Qualifier("deadLetterExchange") deadLetterExchange: DirectExchange,
    ): Binding =
        org.springframework.amqp.core.BindingBuilder.bind(messageMentionsDeadLetterQueue)
            .to(deadLetterExchange)
            .with(MessageMentionsTopology.DEAD_LETTER_ROUTING_KEY)

    /** Creates stateless retry advice that dead-letters messages after final rejection. */
    @Bean
    fun messageMentionsRetryInterceptor(
        @Qualifier("channelActivityRetryPolicy") policy: ChannelActivityRetryPolicy
    ): Advice =
        RetryInterceptorBuilder.stateless()
            .retryPolicy(policy.springRetryPolicy())
            .recoverer(UnreadCapacityRequeueRecoverer())
            .build()

    /**
     * Creates the listener container factory with automatic acknowledgements and bounded retries.
     */
    @Bean
    fun messageMentionsListenerContainerFactory(
        connectionFactory: ConnectionFactory,
        @Qualifier("messageMentionsRetryInterceptor") retryInterceptor: Advice,
    ): SimpleRabbitListenerContainerFactory =
        SimpleRabbitListenerContainerFactory().also { factory ->
            factory.setConnectionFactory(connectionFactory)
            factory.setAcknowledgeMode(AcknowledgeMode.AUTO)
            factory.setDefaultRequeueRejected(false)
            factory.setMissingQueuesFatal(false)
            factory.setAdviceChain(retryInterceptor)
        }
}
