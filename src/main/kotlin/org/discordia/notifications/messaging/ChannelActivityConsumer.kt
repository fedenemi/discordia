package org.discordia.notifications.messaging

import org.discordia.notifications.application.ChannelActivityHandler
import org.discordia.notifications.application.ChannelActivityUpdateOutcome
import org.discordia.notifications.application.PermanentChannelActivityException
import org.discordia.notifications.config.ChannelActivityTopology
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MessageCreatedEvent
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.amqp.rabbit.annotation.RabbitListener
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

/** RabbitMQ consumer that validates message-created events before updating channel activity. */
@Component
@Profile("!migration")
class ChannelActivityConsumer(
    private val objectMapper: ObjectMapper,
    private val handler: ChannelActivityHandler,
) {
    /**
     * Listener entry point for raw AMQP message bodies.
     *
     * Permanent or malformed messages are rejected without requeueing; transient failures escape
     * for the listener retry interceptor to handle.
     */
    @RabbitListener(
        id = ChannelActivityTopology.LISTENER_ID,
        queues = [ChannelActivityTopology.QUEUE],
        containerFactory = "channelActivityListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        consume(body)
    }

    /**
     * Decodes and processes one serialized message-created event.
     *
     * @return the resulting channel-activity update outcome.
     * @throws AmqpRejectAndDontRequeueException if the event is malformed, incompatible, or fails
     *   permanently.
     */
    fun consume(body: ByteArray): ChannelActivityUpdateOutcome {
        val event = parse(body)
        return try {
            handler.handle(event)
        } catch (permanent: PermanentChannelActivityException) {
            throw AmqpRejectAndDontRequeueException(
                "Permanent channel activity processing failure",
                permanent,
            )
        }
    }

    /**
     * Parses [body] as the exact message-created envelope contract.
     *
     * @throws AmqpRejectAndDontRequeueException when parsing or contract validation fails.
     */
    private fun parse(body: ByteArray): MessageCreatedEvent =
        try {
            val event =
                requireNotNull(objectMapper.readValue(body, MESSAGE_CREATED_EVENT_TYPE)) {
                    "Event envelope must not be null"
                }
            require(event.type == EventTypes.MESSAGE_CREATED) {
                "Unexpected event type: ${event.type}"
            }
            event
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException(
                "Malformed or incompatible channel activity event",
                failure,
            )
        }

    private companion object {
        /** Preserves the generic event payload type for Jackson deserialization. */
        private val MESSAGE_CREATED_EVENT_TYPE = object : TypeReference<MessageCreatedEvent>() {}
    }
}
