package org.discordia.notifications.messaging

import java.util.UUID
import org.discordia.notifications.application.DirectMessagePush
import org.discordia.notifications.application.PrivateCallPush
import org.discordia.notifications.application.PushRegistrationStore
import org.discordia.notifications.application.WorkSignal
import org.discordia.notifications.config.PushTopology
import org.discordia.notifications.contract.DirectMessageCreatedEvent
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.PrivateCallRingEndedPayload
import org.discordia.notifications.contract.PrivateCallRingingPayload
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.amqp.ImmediateRequeueAmqpException
import org.springframework.amqp.core.Message
import org.springframework.amqp.rabbit.annotation.RabbitListener
import org.springframework.amqp.rabbit.retry.MessageRecoverer
import org.springframework.amqp.rabbit.retry.RejectAndDontRequeueRecoverer
import org.springframework.context.annotation.Profile
import org.springframework.dao.DataAccessException
import org.springframework.stereotype.Component
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper

/**
 * Turns the Communications direct-message fact into push work.
 *
 * The event is content-free and Communications already applied the contact decision before it
 * committed the message, so Notifications checks only the recipient's account switch, freshness and
 * registered devices. Malformed or incompatible envelopes are dead-lettered immediately; transient
 * database failures use the shared bounded retry before dead-lettering, which at worst loses a
 * best-effort notice that would soon be stale anyway.
 */
@Component
@Profile("!migration")
class DirectMessagePushConsumer(
    private val mapper: ObjectMapper,
    private val handler: DirectMessagePush,
    private val work: WorkSignal = WorkSignal(),
) {
    @RabbitListener(
        id = PushTopology.DIRECT_MESSAGES_LISTENER_ID,
        queues = [PushTopology.DIRECT_MESSAGES_QUEUE],
        containerFactory = "directMessagesListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        try {
            consume(body)
        } finally {
            // Handling may have queued background work; let its worker look now.
            work.signal()
        }
    }

    fun consume(body: ByteArray): Int = handler.handle(parse(body))

    private fun parse(body: ByteArray): DirectMessageCreatedEvent =
        try {
            require(body.size <= MAX_EVENT_BYTES)
            val event = requireNotNull(mapper.readValue(body, EVENT_TYPE))
            require(event.type == EventTypes.DIRECT_MESSAGE_CREATED)
            event
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException("Malformed direct-message event", failure)
        }

    private companion object {
        const val MAX_EVENT_BYTES = 16 * 1024
        val EVENT_TYPE = object : TypeReference<DirectMessageCreatedEvent>() {}
    }
}

/**
 * Turns the two Communications private-call ringing facts into push work.
 *
 * Both event types arrive on one queue so the ringing and ended facts of a call are normally
 * consumed in the order Communications published them; the handlers still tolerate the opposite
 * order and redelivery. The envelope type selects the payload contract before it is bound, and
 * anything else on the queue is a contract violation. Malformed events are dead-lettered at once;
 * transient database failures use the shared bounded retry, which at worst loses a best-effort
 * notice whose call has stopped ringing by then.
 */
@Component
@Profile("!migration")
class PrivateCallPushConsumer(
    private val mapper: ObjectMapper,
    private val handler: PrivateCallPush,
) {
    @RabbitListener(
        id = PushTopology.PRIVATE_CALLS_LISTENER_ID,
        queues = [PushTopology.PRIVATE_CALLS_QUEUE],
        containerFactory = "directMessagesListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        consume(body)
    }

    fun consume(body: ByteArray): Int =
        when (val payload = parse(body)) {
            is PrivateCallRingingPayload -> handler.ringing(payload)
            is PrivateCallRingEndedPayload -> handler.ringEnded(payload)
            else -> error("unreachable: parse returns only the two call payloads")
        }

    private fun parse(body: ByteArray): Any =
        try {
            require(body.size <= MAX_EVENT_BYTES)
            val type = mapper.readTree(body).get("type")?.takeIf(JsonNode::isString)?.asString()
            val event: EventEnvelope<*> =
                when (type) {
                    EventTypes.PRIVATE_CALL_RINGING -> mapper.readValue(body, RINGING_TYPE)
                    EventTypes.PRIVATE_CALL_RING_ENDED -> mapper.readValue(body, RING_ENDED_TYPE)
                    else -> throw IllegalArgumentException("Unexpected private-call event type")
                }
            requireNotNull(event.payload)
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException("Malformed private-call event", failure)
        }

    private companion object {
        const val MAX_EVENT_BYTES = 16 * 1024
        val RINGING_TYPE = object : TypeReference<EventEnvelope<PrivateCallRingingPayload>>() {}
        val RING_ENDED_TYPE =
            object : TypeReference<EventEnvelope<PrivateCallRingEndedPayload>>() {}
    }
}

/**
 * Withdraws push registrations created by a session that Users revoked.
 *
 * A device registration lets Notifications put a notice on a lock screen, so it must not outlive
 * the session that created it: logout elsewhere, "log out everywhere" and staff suspension all
 * arrive as `users.session_revoked.v1`. Only the user and session IDs are read; Users serializes
 * its timestamps with offsets rather than the `Z` form this service's strict envelope requires, and
 * this consumer needs neither time. Deletion is idempotent, so redelivery is harmless.
 */
@Component
@Profile("!migration")
class SessionRevocationConsumer(
    private val mapper: ObjectMapper,
    private val registrations: PushRegistrationStore,
) {
    @RabbitListener(
        id = PushTopology.SESSION_REVOCATIONS_LISTENER_ID,
        queues = [PushTopology.SESSION_REVOCATIONS_QUEUE],
        containerFactory = "sessionRevocationsListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        val (userId, sessionId) = parse(body)
        registrations.revokeSession(userId, sessionId)
    }

    /** Returns the canonical user and session IDs, rejecting anything else to the DLQ. */
    fun parse(body: ByteArray): Pair<UUID, UUID> =
        try {
            require(body.size <= MAX_EVENT_BYTES)
            val event = mapper.readTree(body)
            require(event.isObject && event.text("type") == EventTypes.SESSION_REVOKED)
            val payload = requireNotNull(event.get("payload"))
            require(payload.isObject)
            payload.uuid("user_id") to payload.uuid("session_id")
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException("Malformed session revocation event", failure)
        }

    private fun JsonNode.text(field: String): String {
        val value = requireNotNull(get(field))
        require(value.isString)
        return value.asString()
    }

    private fun JsonNode.uuid(field: String): UUID {
        val raw = text(field)
        val id = UUID.fromString(raw)
        require(id.toString() == raw)
        return id
    }

    private companion object {
        const val MAX_EVENT_BYTES = 16 * 1024
    }
}

/**
 * Keeps a valid revocation on its queue when the database stays unavailable past the bounded
 * listener retries. Losing a revocation would leave a logged-out device receiving notices, whereas
 * requeueing only delays it; malformed events still go to the dead-letter queue.
 */
class SessionRevocationRecoverer : MessageRecoverer {
    private val permanent = RejectAndDontRequeueRecoverer()

    override fun recover(message: Message, cause: Throwable) {
        if (generateSequence(cause) { it.cause }.any { it is DataAccessException })
            throw ImmediateRequeueAmqpException("Session revocation intake unavailable", cause)
        permanent.recover(message, cause)
    }
}
