package org.discordia.notifications.messaging

import org.discordia.notifications.application.PermanentServerDeletionException
import org.discordia.notifications.application.ServerDeletionHandler
import org.discordia.notifications.application.WorkSignal
import org.discordia.notifications.config.ServerDeletionTopology
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.ServerDeletedEvent
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.amqp.rabbit.annotation.RabbitListener
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

/** Validates canonical Servers deletion events before persisting the terminal local fence. */
@Component
@Profile("!migration")
class ServerDeletionConsumer(
    private val objectMapper: ObjectMapper,
    private val handler: ServerDeletionHandler,
    private val work: WorkSignal = WorkSignal(),
) {
    @RabbitListener(
        id = ServerDeletionTopology.LISTENER_ID,
        queues = [ServerDeletionTopology.QUEUE],
        containerFactory = "serverDeletionListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        try {
            consume(body)
        } finally {
            // Handling may have queued background work; let its worker look now.
            work.signal()
        }
    }

    /** Rejects malformed and conflicting requests permanently while transient failures retry. */
    fun consume(body: ByteArray) {
        val event = parse(body)
        try {
            handler.handle(event)
        } catch (failure: PermanentServerDeletionException) {
            throw AmqpRejectAndDontRequeueException(
                "Permanent server deletion processing failure",
                failure,
            )
        }
    }

    private fun parse(body: ByteArray): ServerDeletedEvent =
        try {
            val event =
                requireNotNull(objectMapper.readValue(body, SERVER_DELETED_EVENT_TYPE)) {
                    "Event envelope must not be null"
                }
            require(event.type == EventTypes.SERVER_DELETED) { "Unexpected server deletion type" }
            event
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException(
                "Malformed or incompatible server deletion event",
                failure,
            )
        }

    private companion object {
        private val SERVER_DELETED_EVENT_TYPE = object : TypeReference<ServerDeletedEvent>() {}
    }
}
