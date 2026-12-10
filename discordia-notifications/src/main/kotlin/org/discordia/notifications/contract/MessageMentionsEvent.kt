package org.discordia.notifications.contract

import java.util.UUID
import tools.jackson.databind.annotation.JsonDeserialize
import tools.jackson.databind.annotation.JsonSerialize

/** Source membership incarnation, resolved by Servers before Communications commits the send. */
data class MentionRecipient(val userId: UUID, val membershipId: UUID)

/**
 * Content-free creation fact. A user can occur only once and membership IDs cannot be shared.
 * Preserving the source incarnation prevents a delayed delivery from notifying a later rejoin. The
 * sequence uses the existing signed-64-bit decimal-string transport, with canonical spelling.
 */
data class MessageMentionsCreatedPayload(
    val serverId: UUID,
    val channelId: UUID,
    val messageId: UUID,
    @field:JsonSerialize(using = DecimalStringLongSerializer::class)
    @field:JsonDeserialize(using = MentionSequenceDeserializer::class)
    val sequence: Long,
    val recipients: List<MentionRecipient>,
) {
    init {
        require(sequence > 0)
        require(recipients.size in 1..1000)
        require(recipients.map { it.userId }.distinct().size == recipients.size)
        require(recipients.map { it.membershipId }.distinct().size == recipients.size)
    }
}

/** Event envelope whose exact type is checked by both the envelope and AMQP consumer. */
typealias MessageMentionsCreatedEvent = EventEnvelope<MessageMentionsCreatedPayload>

/** Reject leading zeroes as well as coercion, overflow, zero and negative sequences. */
class MentionSequenceDeserializer : tools.jackson.databind.ValueDeserializer<Long>() {
    override fun deserialize(
        parser: tools.jackson.core.JsonParser,
        context: tools.jackson.databind.DeserializationContext,
    ): Long {
        val sequence = DecimalStringLongDeserializer().deserialize(parser, context)
        require(parser.string == sequence.toString()) { "Noncanonical mention sequence" }
        return sequence
    }
}
