package org.discordia.notifications.config

import org.springframework.amqp.core.AcknowledgeMode
import org.springframework.amqp.core.Binding
import org.springframework.amqp.core.BindingBuilder
import org.springframework.amqp.core.DirectExchange
import org.springframework.amqp.core.Queue
import org.springframework.amqp.core.TopicExchange
import org.springframework.amqp.rabbit.annotation.EnableRabbit
import org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory
import org.springframework.amqp.rabbit.connection.ConnectionFactory
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile

/** Stable RabbitMQ resource names for version-one password-recovery email work. */
object RecoveryEmailTopology {
    /** Identifier used by the listener registry and readiness indicator. */
    const val LISTENER_ID = "recoveryEmailListener"

    /** Producer routing key and versioned event type. */
    const val ROUTING_KEY = "users.password_recovery_requested.v1"

    /** Durable queue owned by Notifications. */
    const val QUEUE = "discordia.notifications.recovery-email.v1"

    /** Retains terminal work discovered while the original broker delivery is still active. */
    const val DEAD_LETTER_QUEUE = "discordia.notifications.recovery-email.v1.dlq"

    /** Direct routing key for recovery messages that need inspection or later handling. */
    const val DEAD_LETTER_ROUTING_KEY = "discordia.notifications.recovery-email.v1.failed"
}

/** Declares recovery topology and a no-retry listener boundary for the DIS-115 slice. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@EnableRabbit
@ConditionalOnProperty(
    prefix = "discordia.recovery-email",
    name = ["enabled"],
    havingValue = "true",
)
class RecoveryEmailMessagingConfiguration {

    /** Declares the durable recovery queue with explicit dead-letter routing. */
    @Bean
    fun recoveryEmailQueue(): Queue =
        Queue(
            RecoveryEmailTopology.QUEUE,
            true,
            false,
            false,
            mapOf(
                "x-dead-letter-exchange" to AmqpTopology.DEAD_LETTER_EXCHANGE,
                "x-dead-letter-routing-key" to RecoveryEmailTopology.DEAD_LETTER_ROUTING_KEY,
            ),
        )

    /** Binds only the agreed version-one Users recovery event. */
    @Bean
    fun recoveryEmailBinding(
        @Qualifier("recoveryEmailQueue") queue: Queue,
        @Qualifier("eventsExchange") exchange: TopicExchange,
    ): Binding = BindingBuilder.bind(queue).to(exchange).with(RecoveryEmailTopology.ROUTING_KEY)

    /**
     * Declares the queue for terminal outcomes found before the original message is acknowledged.
     */
    @Bean
    fun recoveryEmailDeadLetterQueue(): Queue =
        Queue(RecoveryEmailTopology.DEAD_LETTER_QUEUE, true, false, false)

    /** Routes rejected recovery work to its owned dead-letter queue. */
    @Bean
    fun recoveryEmailDeadLetterBinding(
        @Qualifier("recoveryEmailDeadLetterQueue") queue: Queue,
        @Qualifier("deadLetterExchange") exchange: DirectExchange,
    ): Binding =
        BindingBuilder.bind(queue).to(exchange).with(RecoveryEmailTopology.DEAD_LETTER_ROUTING_KEY)

    /** Acknowledges only after durable intake and any immediate attempt transition succeed. */
    @Bean
    fun recoveryEmailListenerContainerFactory(
        connectionFactory: ConnectionFactory
    ): SimpleRabbitListenerContainerFactory =
        SimpleRabbitListenerContainerFactory().also { factory ->
            factory.setConnectionFactory(connectionFactory)
            factory.setAcknowledgeMode(AcknowledgeMode.AUTO)
            factory.setDefaultRequeueRejected(false)
            factory.setMissingQueuesFatal(false)
        }
}
