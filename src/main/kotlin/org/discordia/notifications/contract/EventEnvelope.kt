package org.discordia.notifications.contract

import java.time.Instant
import java.util.UUID
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class EventEnvelope<T>(
    val id: UUID,
    val type: String,
    val occurredAt: Instant,
    val payload: T,
) {

    init {
        val expectedType =
            when (payload) {
                is MessageCreatedPayload -> EventTypes.MESSAGE_CREATED
                is MembershipChangedPayload -> EventTypes.MEMBERSHIP_CHANGED
                is ChannelDeletedPayload -> EventTypes.CHANNEL_DELETED
                is PasswordRecoveryRequestedPayload -> EventTypes.PASSWORD_RECOVERY_REQUESTED
                is ChannelStateDeletedPayload -> EventTypes.CHANNEL_STATE_DELETED
                else -> null
            }
        require(expectedType == null || type == expectedType) {
            "Event type does not match the payload"
        }
    }
}

object EventTypes {
    const val MESSAGE_CREATED = "communications.message_created.v1"
    const val MEMBERSHIP_CHANGED = "servers.membership_changed.v1"
    const val CHANNEL_DELETED = "servers.channel_deleted.v1"
    const val PASSWORD_RECOVERY_REQUESTED = "users.password_recovery_requested.v1"
    const val CHANNEL_STATE_DELETED = "notifications.channel_state_deleted.v1"
}

typealias MessageCreatedEvent = EventEnvelope<MessageCreatedPayload>

typealias MembershipChangedEvent = EventEnvelope<MembershipChangedPayload>

typealias ChannelDeletedEvent = EventEnvelope<ChannelDeletedPayload>

typealias PasswordRecoveryRequestedEvent = EventEnvelope<PasswordRecoveryRequestedPayload>

typealias ChannelStateDeletedEvent = EventEnvelope<ChannelStateDeletedPayload>
