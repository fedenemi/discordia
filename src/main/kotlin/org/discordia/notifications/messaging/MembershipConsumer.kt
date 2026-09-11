package org.discordia.notifications.messaging

import org.discordia.notifications.application.MembershipHandler
import org.discordia.notifications.application.MembershipUpdateOutcome
import org.discordia.notifications.application.PermanentMembershipException
import org.discordia.notifications.config.MembershipTopology
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MembershipChangedEvent
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.amqp.rabbit.annotation.RabbitListener
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

/** RabbitMQ consumer that validates membership-changed events before updating read eligibility. */
@Component
@Profile("!migration")
class MembershipConsumer(
    private val objectMapper: ObjectMapper,
    private val handler: MembershipHandler,
) {
    /**
     * Listener entry point for raw AMQP membership messages.
     *
     * Permanent or malformed messages are rejected without requeueing; transient failures escape
     * for the listener retry interceptor to handle.
     */
    @RabbitListener(
        id = MembershipTopology.LISTENER_ID,
        queues = [MembershipTopology.QUEUE],
        containerFactory = "membershipListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        consume(body)
    }

    /**
     * Decodes and processes one serialized membership-changed event.
     *
     * @return whether the membership projection changed.
     * @throws AmqpRejectAndDontRequeueException if the event is malformed, incompatible, or fails
     *   permanently.
     */
    fun consume(body: ByteArray): MembershipUpdateOutcome {
        val event = parse(body)
        return try {
            handler.handle(event)
        } catch (permanent: PermanentMembershipException) {
            throw AmqpRejectAndDontRequeueException(
                "Permanent membership processing failure",
                permanent,
            )
        }
    }

    /**
     * Parses [body] as the exact membership-changed envelope contract.
     *
     * @throws AmqpRejectAndDontRequeueException when parsing or contract validation fails.
     */
    private fun parse(body: ByteArray): MembershipChangedEvent =
        try {
            val event =
                requireNotNull(objectMapper.readValue(body, MEMBERSHIP_EVENT_TYPE)) {
                    "Event envelope must not be null"
                }
            require(event.type == EventTypes.MEMBERSHIP_CHANGED) {
                "Unexpected event type: ${event.type}"
            }
            event
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException(
                "Malformed or incompatible membership event",
                failure,
            )
        }

    private companion object {
        /** Preserves the generic event payload type for Jackson deserialization. */
        private val MEMBERSHIP_EVENT_TYPE = object : TypeReference<MembershipChangedEvent>() {}
    }
}
