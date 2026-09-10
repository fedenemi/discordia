package org.discordia.notifications.config

import org.aopalliance.aop.Advice
import org.discordia.notifications.messaging.ChannelActivityRetryPolicy
import org.springframework.amqp.core.AcknowledgeMode
import org.springframework.amqp.core.Binding
import org.springframework.amqp.core.DirectExchange
import org.springframework.amqp.core.Queue
import org.springframework.amqp.core.TopicExchange
import org.springframework.amqp.rabbit.annotation.EnableRabbit
import org.springframework.amqp.rabbit.config.RetryInterceptorBuilder
import org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory
import org.springframework.amqp.rabbit.connection.ConnectionFactory
import org.springframework.amqp.rabbit.retry.RejectAndDontRequeueRecoverer
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile

/** Stable RabbitMQ resource names for the channel-activity projection. */
object ChannelActivityTopology {
    /** Identifier of the Spring listener container used by readiness checks. */
    const val LISTENER_ID = "channelActivityListener"

    /** Shared topic exchange that receives domain events. */
    const val EVENTS_EXCHANGE = "discordia.events"

    /** Routing key for version 1 message-created events. */
    const val ROUTING_KEY = "communications.message_created.v1"

    /** Durable queue consumed by the channel-activity projection. */
    const val QUEUE = "discordia.notifications.channel-activity.v1"

    /** Direct exchange for messages that exhaust retries or must not be retried. */
    const val DEAD_LETTER_EXCHANGE = "discordia.dead-letter"

    /** Durable queue retaining failed channel-activity messages. */
    const val DEAD_LETTER_QUEUE = "discordia.notifications.channel-activity.v1.dlq"

    /** Routing key used to send failed messages to [DEAD_LETTER_QUEUE]. */
    const val DEAD_LETTER_ROUTING_KEY = "discordia.notifications.channel-activity.v1.failed"
}

/** Declares the channel-activity AMQP topology, retry advice, and listener container. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@EnableRabbit
class ChannelActivityMessagingConfiguration {
    /** Declares the durable shared topic exchange for domain events. */
    @Bean
    fun eventsExchange(): TopicExchange =
        TopicExchange(ChannelActivityTopology.EVENTS_EXCHANGE, true, false)

    /** Declares the durable channel-activity queue with dead-letter routing. */
    @Bean
    fun channelActivityQueue(): Queue =
        Queue(
            ChannelActivityTopology.QUEUE,
            true,
            false,
            false,
            mapOf(
                "x-dead-letter-exchange" to ChannelActivityTopology.DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key" to ChannelActivityTopology.DEAD_LETTER_ROUTING_KEY,
            ),
        )

    /** Binds the channel-activity queue to message-created events. */
    @Bean
    fun channelActivityBinding(
        channelActivityQueue: Queue,
        eventsExchange: TopicExchange,
    ): Binding =
        org.springframework.amqp.core.BindingBuilder.bind(channelActivityQueue)
            .to(eventsExchange)
            .with(ChannelActivityTopology.ROUTING_KEY)

    /** Declares the durable direct exchange for failed event deliveries. */
    @Bean
    fun deadLetterExchange(): DirectExchange =
        DirectExchange(ChannelActivityTopology.DEAD_LETTER_EXCHANGE, true, false)

    /** Declares the durable queue that retains failed channel-activity messages. */
    @Bean
    fun channelActivityDeadLetterQueue(): Queue =
        Queue(ChannelActivityTopology.DEAD_LETTER_QUEUE, true, false, false)

    /** Binds the dead-letter queue to failed channel-activity deliveries. */
    @Bean
    fun channelActivityDeadLetterBinding(
        channelActivityDeadLetterQueue: Queue,
        deadLetterExchange: DirectExchange,
    ): Binding =
        org.springframework.amqp.core.BindingBuilder.bind(channelActivityDeadLetterQueue)
            .to(deadLetterExchange)
            .with(ChannelActivityTopology.DEAD_LETTER_ROUTING_KEY)

    /** Creates the failure classifier and bounded retry schedule. */
    @Bean
    fun channelActivityRetryPolicy(): ChannelActivityRetryPolicy = ChannelActivityRetryPolicy()

    /** Creates stateless retry advice that dead-letters messages after final rejection. */
    @Bean
    fun channelActivityRetryInterceptor(policy: ChannelActivityRetryPolicy): Advice =
        RetryInterceptorBuilder.stateless()
            .retryPolicy(policy.springRetryPolicy())
            .recoverer(RejectAndDontRequeueRecoverer())
            .build()

    /**
     * Creates the listener container factory with automatic acknowledgements and bounded retries.
     */
    @Bean
    fun channelActivityListenerContainerFactory(
        connectionFactory: ConnectionFactory,
        @Qualifier("channelActivityRetryInterceptor") retryInterceptor: Advice,
    ): SimpleRabbitListenerContainerFactory =
        SimpleRabbitListenerContainerFactory().also { factory ->
            factory.setConnectionFactory(connectionFactory)
            factory.setAcknowledgeMode(AcknowledgeMode.AUTO)
            factory.setDefaultRequeueRejected(false)
            factory.setMissingQueuesFatal(false)
            factory.setAdviceChain(retryInterceptor)
        }
}
