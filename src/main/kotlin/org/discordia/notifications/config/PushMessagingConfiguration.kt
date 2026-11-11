package org.discordia.notifications.config

import org.aopalliance.aop.Advice
import org.discordia.notifications.messaging.ChannelActivityRetryPolicy
import org.discordia.notifications.messaging.SessionRevocationRecoverer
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
import org.springframework.amqp.rabbit.retry.MessageRecoverer
import org.springframework.amqp.rabbit.retry.RejectAndDontRequeueRecoverer
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile

/** Stable RabbitMQ resource names for the two push-related projections. */
object PushTopology {
    /** Listener container ID used by the direct-message readiness check. */
    const val DIRECT_MESSAGES_LISTENER_ID = "directMessagesListener"

    /** Routing key of the Communications-owned direct-message creation fact. */
    const val DIRECT_MESSAGES_ROUTING_KEY = "communications.direct_message_created.v1"

    /** Durable queue that turns new direct messages into push work. */
    const val DIRECT_MESSAGES_QUEUE = "discordia.notifications.direct-messages.v1"

    /** Durable queue retaining malformed or exhausted direct-message deliveries. */
    const val DIRECT_MESSAGES_DEAD_LETTER_QUEUE = "discordia.notifications.direct-messages.v1.dlq"

    /** Routing key used to send failed direct-message deliveries to their dead-letter queue. */
    const val DIRECT_MESSAGES_DEAD_LETTER_ROUTING_KEY =
        "discordia.notifications.direct-messages.v1.failed"

    /** Listener container ID used by the session-revocation readiness check. */
    const val SESSION_REVOCATIONS_LISTENER_ID = "sessionRevocationsListener"

    /** Routing key of the Users-owned session revocation event. */
    const val SESSION_REVOCATIONS_ROUTING_KEY = "users.session_revoked.v1"

    /** Durable queue that withdraws device registrations of revoked sessions. */
    const val SESSION_REVOCATIONS_QUEUE = "discordia.notifications.session-revocations.v1"

    /** Durable queue retaining malformed or exhausted revocation deliveries. */
    const val SESSION_REVOCATIONS_DEAD_LETTER_QUEUE =
        "discordia.notifications.session-revocations.v1.dlq"

    /** Routing key used to send failed revocation deliveries to their dead-letter queue. */
    const val SESSION_REVOCATIONS_DEAD_LETTER_ROUTING_KEY =
        "discordia.notifications.session-revocations.v1.failed"
}

/**
 * Declares the durable direct-message and session-revocation queues.
 *
 * Both listeners run even while push delivery is disabled. The revocation consumer must always be
 * able to withdraw registrations, and declaring the direct-message queue lets Communications route
 * its mandatory event; the direct-message handler simply records nothing while push is off. Both
 * reuse the shared bounded retry schedule (1 s, 2 s, 4 s). Exhausted direct-message deliveries are
 * dead-lettered; revocations requeue on database failure because losing one is a security issue.
 */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@EnableRabbit
class PushMessagingConfiguration {
    @Bean
    fun directMessagesQueue(): Queue =
        durableQueue(
            PushTopology.DIRECT_MESSAGES_QUEUE,
            PushTopology.DIRECT_MESSAGES_DEAD_LETTER_ROUTING_KEY,
        )

    @Bean
    fun directMessagesBinding(
        directMessagesQueue: Queue,
        @Qualifier("eventsExchange") eventsExchange: TopicExchange,
    ): Binding =
        BindingBuilder.bind(directMessagesQueue)
            .to(eventsExchange)
            .with(PushTopology.DIRECT_MESSAGES_ROUTING_KEY)

    @Bean
    fun directMessagesDeadLetterQueue(): Queue =
        Queue(PushTopology.DIRECT_MESSAGES_DEAD_LETTER_QUEUE, true, false, false)

    @Bean
    fun directMessagesDeadLetterBinding(
        directMessagesDeadLetterQueue: Queue,
        @Qualifier("deadLetterExchange") deadLetterExchange: DirectExchange,
    ): Binding =
        BindingBuilder.bind(directMessagesDeadLetterQueue)
            .to(deadLetterExchange)
            .with(PushTopology.DIRECT_MESSAGES_DEAD_LETTER_ROUTING_KEY)

    @Bean
    fun sessionRevocationsQueue(): Queue =
        durableQueue(
            PushTopology.SESSION_REVOCATIONS_QUEUE,
            PushTopology.SESSION_REVOCATIONS_DEAD_LETTER_ROUTING_KEY,
        )

    @Bean
    fun sessionRevocationsBinding(
        sessionRevocationsQueue: Queue,
        @Qualifier("eventsExchange") eventsExchange: TopicExchange,
    ): Binding =
        BindingBuilder.bind(sessionRevocationsQueue)
            .to(eventsExchange)
            .with(PushTopology.SESSION_REVOCATIONS_ROUTING_KEY)

    @Bean
    fun sessionRevocationsDeadLetterQueue(): Queue =
        Queue(PushTopology.SESSION_REVOCATIONS_DEAD_LETTER_QUEUE, true, false, false)

    @Bean
    fun sessionRevocationsDeadLetterBinding(
        sessionRevocationsDeadLetterQueue: Queue,
        @Qualifier("deadLetterExchange") deadLetterExchange: DirectExchange,
    ): Binding =
        BindingBuilder.bind(sessionRevocationsDeadLetterQueue)
            .to(deadLetterExchange)
            .with(PushTopology.SESSION_REVOCATIONS_DEAD_LETTER_ROUTING_KEY)

    /** Direct messages: three bounded retries, then the dead-letter queue. */
    @Bean
    fun directMessagesListenerContainerFactory(
        connectionFactory: ConnectionFactory,
        @Qualifier("channelActivityRetryPolicy") policy: ChannelActivityRetryPolicy,
    ): SimpleRabbitListenerContainerFactory =
        containerFactory(connectionFactory, retry(policy, RejectAndDontRequeueRecoverer()))

    /** Revocations: three bounded retries, then requeue on database failure (see recoverer). */
    @Bean
    fun sessionRevocationsListenerContainerFactory(
        connectionFactory: ConnectionFactory,
        @Qualifier("channelActivityRetryPolicy") policy: ChannelActivityRetryPolicy,
    ): SimpleRabbitListenerContainerFactory =
        containerFactory(connectionFactory, retry(policy, SessionRevocationRecoverer()))

    private fun retry(policy: ChannelActivityRetryPolicy, recoverer: MessageRecoverer): Advice =
        RetryInterceptorBuilder.stateless()
            .retryPolicy(policy.springRetryPolicy())
            .recoverer(recoverer)
            .build()

    /** AUTO acknowledgement: a delivery is acknowledged only after its handler committed. */
    private fun containerFactory(connectionFactory: ConnectionFactory, retry: Advice) =
        SimpleRabbitListenerContainerFactory().also { factory ->
            factory.setConnectionFactory(connectionFactory)
            factory.setAcknowledgeMode(AcknowledgeMode.AUTO)
            factory.setDefaultRequeueRejected(false)
            factory.setMissingQueuesFatal(false)
            factory.setAdviceChain(retry)
        }

    private fun durableQueue(name: String, deadLetterRoutingKey: String) =
        Queue(
            name,
            true,
            false,
            false,
            mapOf(
                "x-dead-letter-exchange" to AmqpTopology.DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key" to deadLetterRoutingKey,
            ),
        )
}
