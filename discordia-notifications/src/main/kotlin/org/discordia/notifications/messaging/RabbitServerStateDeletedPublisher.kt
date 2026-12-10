package org.discordia.notifications.messaging

import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.discordia.notifications.application.ServerDeletionAcknowledgement
import org.discordia.notifications.application.ServerStateDeletedPublisher
import org.discordia.notifications.config.AmqpTopology
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.ServerStateDeletedEvent
import org.discordia.notifications.contract.ServerStateDeletedPayload
import org.slf4j.LoggerFactory
import org.springframework.amqp.AmqpException
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.rabbit.connection.CorrelationData
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import tools.jackson.databind.ObjectMapper

/** Publishes stable server-deletion acknowledgements with broker confirms and return detection. */
@Component
@Profile("!migration")
class RabbitServerStateDeletedPublisher(
    private val rabbitTemplate: RabbitTemplate,
    private val objectMapper: ObjectMapper,
) : ServerStateDeletedPublisher {
    override fun publish(acknowledgement: ServerDeletionAcknowledgement): Boolean {
        val event =
            ServerStateDeletedEvent(
                id = acknowledgement.eventId,
                type = EventTypes.SERVER_STATE_DELETED,
                occurredAt = acknowledgement.completedAt,
                payload =
                    ServerStateDeletedPayload(
                        serverId = acknowledgement.serverId,
                        sourceEventId = acknowledgement.sourceEventId,
                        completedAt = acknowledgement.completedAt,
                    ),
            )
        val properties =
            MessageProperties().also {
                it.contentType = MessageProperties.CONTENT_TYPE_JSON
                it.messageId = acknowledgement.eventId.toString()
            }
        val correlation = CorrelationData()
        return try {
            rabbitTemplate.send(
                AmqpTopology.EVENTS_EXCHANGE,
                EventTypes.SERVER_STATE_DELETED,
                Message(objectMapper.writeValueAsBytes(event), properties),
                correlation,
            )
            val confirm = correlation.future.get(CONFIRM_TIMEOUT_MILLIS, TimeUnit.MILLISECONDS)
            (confirm.ack && correlation.returned == null).also { published ->
                if (!published) logPending(acknowledgement)
            }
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

    private fun logPending(acknowledgement: ServerDeletionAcknowledgement) {
        logger.warn(
            "Server-state deletion acknowledgement {} remains pending after uncertain publication",
            acknowledgement.eventId,
        )
    }

    private companion object {
        const val CONFIRM_TIMEOUT_MILLIS = 2_000L
        val logger = LoggerFactory.getLogger(RabbitServerStateDeletedPublisher::class.java)
    }
}
