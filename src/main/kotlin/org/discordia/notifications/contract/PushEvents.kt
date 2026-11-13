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
