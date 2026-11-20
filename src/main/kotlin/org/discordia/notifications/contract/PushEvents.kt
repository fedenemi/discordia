package org.discordia.notifications.contract

import java.time.Instant
import java.util.UUID
import tools.jackson.databind.annotation.JsonDeserialize
import tools.jackson.databind.annotation.JsonSerialize

/**
 * Content-free fact that Communications committed a new private message.
 *
 * Communications owns the conversation, its text and the contact decision that admitted the send;
 * this payload carries only the identifiers Notifications needs to address a push notice. It never
 * contains text, digests or the client's retry identifier, so a broker or dead-letter reader learns
 * only who wrote to whom and when. The author and recipient must differ because self-sends are
 * rejected by the producer; a payload violating that is malformed rather than a valid no-op.
 */
data class DirectMessageCreatedPayload(
    val conversationId: UUID,
    val messageId: UUID,
    val authorId: UUID,
    val recipientId: UUID,
    @field:JsonSerialize(using = DecimalStringLongSerializer::class)
    @field:JsonDeserialize(using = MentionSequenceDeserializer::class)
    val sequence: Long,
    val createdAt: Instant,
) {
    init {
        require(sequence > 0)
        require(authorId != recipientId)
    }
}

/** Event envelope whose exact type is checked by both the envelope and AMQP consumer. */
typealias DirectMessageCreatedEvent = EventEnvelope<DirectMessageCreatedPayload>

/**
 * Why a private call stopped ringing, as published by Communications.
 *
 * `answered` is the only outcome that leaves the call alive. [missed] separates the outcomes the
 * callee did not decide (the caller gave up, nobody answered or the caller lost its connection)
 * from the ones the callee handled on some device, because only the former deserve a "missed call"
 * notice.
 */
enum class PrivateCallRingOutcome(val wire: String, val missed: Boolean) {
    ANSWERED("answered", false),
    REJECTED("rejected", false),
    CANCELLED("cancelled", true),
    NO_ANSWER("no_answer", true),
    DISCONNECTED("disconnected", true),
    TRANSPORT_UNAVAILABLE("transport_unavailable", true);

    companion object {
        fun fromWire(value: String): PrivateCallRingOutcome? = entries.singleOrNull {
            it.wire == value
        }
    }
}

/**
 * Content-free fact that Communications reserved a new private call that rings until
 * [ringDeadline].
 *
 * Communications owns the call, its admission (conversation membership and the Users contact
 * decision) and its lifecycle; this payload only lets Notifications ring the callee's devices whose
 * app is not open. It carries no endpoint, lease or negotiation data. The deadline travels with the
 * fact because a ringing notice sent after it would announce a call that no longer rings.
 */
data class PrivateCallRingingPayload(
    val callId: UUID,
    val conversationId: UUID,
    val callerId: UUID,
    val calleeId: UUID,
    val startedAt: Instant,
    val ringDeadline: Instant,
) {
    init {
        require(callerId != calleeId)
        require(ringDeadline.isAfter(startedAt))
    }
}

/**
 * Content-free fact that a private call left the ringing state.
 *
 * [outcome] stays a wire string so an unknown value fails validation here, turning the event into a
 * dead-lettered contract violation instead of a notice with a guessed text.
 */
data class PrivateCallRingEndedPayload(
    val callId: UUID,
    val conversationId: UUID,
    val callerId: UUID,
    val calleeId: UUID,
    val outcome: String,
    val endedAt: Instant,
) {
    init {
        require(callerId != calleeId)
        require(PrivateCallRingOutcome.fromWire(outcome) != null)
    }
}
