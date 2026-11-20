package org.discordia.notifications.messaging

import java.time.Instant
import java.util.UUID
import org.discordia.notifications.application.HistoryLiveCues
import org.discordia.notifications.config.AmqpTopology
import org.slf4j.LoggerFactory
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageDeliveryMode
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.rabbit.connection.CorrelationData
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionSynchronization
import org.springframework.transaction.support.TransactionSynchronizationManager
import tools.jackson.databind.ObjectMapper

/**
 * Publishes `notifications.live_dispatch.v1` cues that Communications relays over the session
 * socket (contract: `discordia-infra/docs/contracts/realtime-gateway-v1.md`).
 *
 * The cue is sent after the transaction commits, so a client that re-reads on receiving it always
 * finds the new entry, and a rolled-back delivery announces nothing. It is deliberately not written
 * to an outbox: it is a freshness hint with no durable consumer, clients re-read their history when
 * the session socket reconnects, and a lost cue costs only that delay. For the same reason a broker
 * failure is logged and swallowed instead of failing the mention that was already recorded. The
 * correlation object only keeps an unroutable return (no Communications process connected) from
 * being reported as an error; its confirmation is not awaited.
 */
@Component
@Profile("!migration")
class RabbitHistoryLiveCues(
    private val rabbitTemplate: RabbitTemplate,
    private val mapper: ObjectMapper,
) : HistoryLiveCues {

    override fun historyChanged(userIds: Collection<UUID>) {
        val recipients = userIds.distinct()
        if (recipients.isEmpty()) return
        if (!TransactionSynchronizationManager.isSynchronizationActive()) {
            publish(recipients)
            return
        }
        TransactionSynchronizationManager.registerSynchronization(
            object : TransactionSynchronization {
                override fun afterCommit() = publish(recipients)
            }
        )
    }

    /**
     * The relay accepts at most [MAX_RECIPIENTS] users per event, so larger audiences are split.
     */
    private fun publish(recipients: List<UUID>) {
        recipients.chunked(MAX_RECIPIENTS).forEach { chunk ->
            try {
                send(chunk)
            } catch (failure: Exception) {
                logger.warn(
                    "History live cue was not published failure_type={}",
                    failure.javaClass.simpleName,
                )
            }
        }
    }

    private fun send(recipients: List<UUID>) {
        val id = UUID.randomUUID()
        val body =
            mapper.writeValueAsBytes(
                mapOf(
                    "id" to id.toString(),
                    "type" to TYPE,
                    "occurred_at" to Instant.now().toString(),
                    "payload" to
                        mapOf(
                            "audience" to
                                mapOf(
                                    "kind" to "users",
                                    "user_ids" to recipients.map(UUID::toString),
                                ),
                            "event" to HISTORY_CHANGED,
                            "data" to emptyMap<String, Any>(),
                        ),
                )
            )
        val properties =
            MessageProperties().also {
                it.contentType = MessageProperties.CONTENT_TYPE_JSON
                it.deliveryMode = MessageDeliveryMode.NON_PERSISTENT
                it.messageId = id.toString()
                it.type = TYPE
            }
        rabbitTemplate.send(
            AmqpTopology.EVENTS_EXCHANGE,
            TYPE,
            Message(body, properties),
            CorrelationData(id.toString()),
        )
    }

    companion object {
        const val TYPE = "notifications.live_dispatch.v1"
        const val HISTORY_CHANGED = "notification.history.changed"
        const val MAX_RECIPIENTS = 20
        private val logger = LoggerFactory.getLogger(RabbitHistoryLiveCues::class.java)
    }
}
