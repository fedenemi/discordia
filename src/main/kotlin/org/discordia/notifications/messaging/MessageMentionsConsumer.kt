package org.discordia.notifications.messaging

import org.discordia.notifications.application.MentionIdentityConflictException
import org.discordia.notifications.application.MessageMentions
import org.discordia.notifications.application.WorkSignal
import org.discordia.notifications.config.MessageMentionsTopology
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MessageMentionsCreatedEvent
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.amqp.rabbit.annotation.RabbitListener
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

/**
 * Accepts only the membership-aware creation contract. Old user-only payloads are rejected rather
 * than assigned to a possibly newer membership. The handler commits before listener AUTO-ack;
 * projection lag and capacity failures escape to the durable requeue policy.
 */
@Component
@Profile("!migration")
class MessageMentionsConsumer(
    private val mapper: ObjectMapper,
    private val handler: MessageMentions,
    private val work: WorkSignal = WorkSignal(),
) {
    @RabbitListener(
        id = MessageMentionsTopology.LISTENER_ID,
        queues = [MessageMentionsTopology.QUEUE],
        containerFactory = "messageMentionsListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        try {
            consume(body)
        } finally {
            // Handling may have queued background work; let its worker look now.
            work.signal()
        }
    }

    fun consume(body: ByteArray): Int {
        val event = parse(body)
        return try {
            handler.handle(event)
        } catch (failure: MentionIdentityConflictException) {
            throw AmqpRejectAndDontRequeueException(
                "Conflicting mention source identities",
                failure,
            )
        }
    }

    /** The 256 KiB bound accommodates the approved 1,000 membership/user pairs without content. */
    private fun parse(body: ByteArray): MessageMentionsCreatedEvent =
        try {
            require(body.size <= 256 * 1024)
            val event = requireNotNull(mapper.readValue(body, EVENT_TYPE))
            require(event.type == EventTypes.MESSAGE_MENTIONS_CREATED)
            event
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException(
                "Malformed or incompatible mention event",
                failure,
            )
        }

    private companion object {
        val EVENT_TYPE = object : TypeReference<MessageMentionsCreatedEvent>() {}
    }
}
