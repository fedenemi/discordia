package org.discordia.notifications.messaging

import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.discordia.notifications.application.ChannelDeletionAcknowledgement
import org.discordia.notifications.application.ChannelStateDeletedPublisher
import org.discordia.notifications.config.AmqpTopology
import org.discordia.notifications.contract.ChannelStateDeletedEvent
import org.discordia.notifications.contract.ChannelStateDeletedPayload
import org.discordia.notifications.contract.EventTypes
import org.slf4j.LoggerFactory
import org.springframework.amqp.AmqpException
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.rabbit.connection.CorrelationData
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import tools.jackson.databind.ObjectMapper

/** Publishes stable deletion acknowledgements and waits for broker confirmation and routing. */
@Component
@Profile("!migration")
class RabbitChannelStateDeletedPublisher(
    private val rabbitTemplate: RabbitTemplate,
    private val objectMapper: ObjectMapper,
) : ChannelStateDeletedPublisher {

    /**
     * Returns success only for an acknowledged, nonreturned message. A timeout, nack, return, or
     * transport failure leaves the outbox row pending; retries keep its event ID, so a confirm
     * followed by a process crash can produce a duplicate that consumers must deduplicate.
     */
    override fun publish(acknowledgement: ChannelDeletionAcknowledgement): Boolean {
        val event =
            ChannelStateDeletedEvent(
                id = acknowledgement.eventId,
                type = EventTypes.CHANNEL_STATE_DELETED,
                occurredAt = acknowledgement.completedAt,
                payload =
                    ChannelStateDeletedPayload(
                        serverId = acknowledgement.serverId,
                        channelId = acknowledgement.channelId,
                        sourceEventId = acknowledgement.sourceEventId,
                        completedAt = acknowledgement.completedAt,
                    ),
            )
        val properties =
            MessageProperties().also {
                it.contentType = MessageProperties.CONTENT_TYPE_JSON
                it.messageId = acknowledgement.eventId.toString()
            }
        val message = Message(objectMapper.writeValueAsBytes(event), properties)
        val correlation = CorrelationData()

        return try {
            rabbitTemplate.send(
                AmqpTopology.EVENTS_EXCHANGE,
                EventTypes.CHANNEL_STATE_DELETED,
                message,
                correlation,
            )
            val confirm = correlation.future.get(CONFIRM_TIMEOUT_MILLIS, TimeUnit.MILLISECONDS)
            val published = confirm.ack && correlation.returned == null
            if (!published) logPending(acknowledgement)
            published
        } catch (_: TimeoutException) {
            logPending(acknowledgement)
            false
        } catch (_: ExecutionException) {
            logPending(acknowledgement)
            false
        } catch (_: AmqpException) {
            logPending(acknowledgement)
            false
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            logPending(acknowledgement)
            false
        }
    }

    /**
     * Logs retryable publication uncertainty without including the event body or broker details.
     */
    private fun logPending(acknowledgement: ChannelDeletionAcknowledgement) {
        logger.warn(
            "Channel-state deletion acknowledgement {} remains pending after uncertain publication",
            acknowledgement.eventId,
        )
    }

    private companion object {
        /** Upper bound for each broker confirm wait; expiry leaves the durable row retryable. */
        const val CONFIRM_TIMEOUT_MILLIS = 2_000L
        val logger = LoggerFactory.getLogger(RabbitChannelStateDeletedPublisher::class.java)
    }
}
