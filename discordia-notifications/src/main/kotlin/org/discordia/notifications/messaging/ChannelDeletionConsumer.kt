package org.discordia.notifications.messaging

import org.discordia.notifications.application.ChannelDeletionHandler
import org.discordia.notifications.application.PermanentChannelDeletionException
import org.discordia.notifications.application.WorkSignal
import org.discordia.notifications.config.ChannelDeletionTopology
import org.discordia.notifications.contract.ChannelDeletedEvent
import org.discordia.notifications.contract.EventTypes
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.amqp.rabbit.annotation.RabbitListener
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

/**
 * RabbitMQ boundary that validates channel-deletion envelopes before the durable fence is written.
 */
@Component
@Profile("!migration")
class ChannelDeletionConsumer(
    private val objectMapper: ObjectMapper,
    private val handler: ChannelDeletionHandler,
    private val work: WorkSignal = WorkSignal(),
) {

    /** Returns from the listener only after the deletion fence transaction has committed. */
    @RabbitListener(
        id = ChannelDeletionTopology.LISTENER_ID,
        queues = [ChannelDeletionTopology.QUEUE],
        containerFactory = "channelDeletionListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        try {
            consume(body)
        } finally {
            // Handling may have queued background work; let its worker look now.
            work.signal()
        }
    }

    /** Rejects invalid or conflicting requests permanently and retries transient store failures. */
    fun consume(body: ByteArray) {
        val event = parse(body)
        try {
            handler.handle(event)
        } catch (failure: PermanentChannelDeletionException) {
            throw AmqpRejectAndDontRequeueException(
                "Permanent channel deletion processing failure",
                failure,
            )
        }
    }

    /**
     * Uses strict UUID, UTC timestamp, version, and payload validation at the transport boundary.
     */
    private fun parse(body: ByteArray): ChannelDeletedEvent =
        try {
            val event =
                requireNotNull(objectMapper.readValue(body, CHANNEL_DELETED_EVENT_TYPE)) {
                    "Event envelope must not be null"
                }
            require(event.type == EventTypes.CHANNEL_DELETED) { "Unexpected channel deletion type" }
            event
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException(
                "Malformed or incompatible channel deletion event",
                failure,
            )
        }

    private companion object {
        /** Retains the exact event payload type for Jackson's generic envelope binding. */
        private val CHANNEL_DELETED_EVENT_TYPE = object : TypeReference<ChannelDeletedEvent>() {}
    }
}
