package org.discordia.notifications.contract

import java.time.Instant
import java.util.UUID
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

/**
 * Transport envelope shared by notification-domain events.
 *
 * Known payload types are validated against their canonical [type] so an event cannot be
 * deserialized with a mismatched routing contract.
 *
 * @param T payload type carried by the event.
 * @property id globally unique event identifier used for idempotency and tracing.
 * @property type versioned event type from [EventTypes].
 * @property occurredAt instant at which the source service emitted the event.
 * @property payload event-specific data.
 * @throws IllegalArgumentException if a known payload does not match [type].
 */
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
                is MessageMentionsCreatedPayload -> EventTypes.MESSAGE_MENTIONS_CREATED
                is DirectMessageCreatedPayload -> EventTypes.DIRECT_MESSAGE_CREATED
                is PrivateCallRingingPayload -> EventTypes.PRIVATE_CALL_RINGING
                is PrivateCallRingEndedPayload -> EventTypes.PRIVATE_CALL_RING_ENDED
                is MessageCreatedPayload -> EventTypes.MESSAGE_CREATED
                is MembershipChangedPayload -> EventTypes.MEMBERSHIP_CHANGED
                is ChannelDeletedPayload -> EventTypes.CHANNEL_DELETED
                is ServerDeletedPayload -> EventTypes.SERVER_DELETED
                is PasswordRecoveryRequestedPayload -> EventTypes.PASSWORD_RECOVERY_REQUESTED
                is ChannelStateDeletedPayload -> EventTypes.CHANNEL_STATE_DELETED
                is ServerStateDeletedPayload -> EventTypes.SERVER_STATE_DELETED
                else -> null
            }
        require(expectedType == null || type == expectedType) {
            "Event type does not match the payload"
        }
    }
}

/** Canonical, versioned type names used by notification event envelopes and routing keys. */
object EventTypes {
    const val MESSAGE_MENTIONS_CREATED = "communications.message_mentions_created.v1"

    /** A new private message was committed by the communications service. */
    const val DIRECT_MESSAGE_CREATED = "communications.direct_message_created.v1"

    /** Communications reserved a private call that is now ringing. */
    const val PRIVATE_CALL_RINGING = "communications.private_call_ringing.v1"

    /** A private call stopped ringing: answered, rejected, cancelled or expired. */
    const val PRIVATE_CALL_RING_ENDED = "communications.private_call_ring_ended.v1"

    /** Users revoked one authenticated session (logout, suspension or security action). */
    const val SESSION_REVOKED = "users.session_revoked.v1"

    /** A message was created by the communications service. */
    const val MESSAGE_CREATED = "communications.message_created.v1"

    /** A server membership was added, updated, or removed. */
    const val MEMBERSHIP_CHANGED = "servers.membership_changed.v1"

    /** A server channel was marked for deletion. */
    const val CHANNEL_DELETED = "servers.channel_deleted.v1"

    /** A server was terminally marked for administrative deletion. */
    const val SERVER_DELETED = "servers.server_deleted.v1"

    /** A user requested a password-recovery email. */
    const val PASSWORD_RECOVERY_REQUESTED = "users.password_recovery_requested.v1"

    /** Notification-owned state for a deleted channel was removed. */
    const val CHANNEL_STATE_DELETED = "notifications.channel_state_deleted.v1"

    /** Notification-owned state for a deleted server was removed. */
    const val SERVER_STATE_DELETED = "notifications.server_state_deleted.v1"
}

/** Event envelope for [MessageCreatedPayload]. */
typealias MessageCreatedEvent = EventEnvelope<MessageCreatedPayload>

/** Event envelope for [MembershipChangedPayload]. */
typealias MembershipChangedEvent = EventEnvelope<MembershipChangedPayload>

/** Event envelope for [ChannelDeletedPayload]. */
typealias ChannelDeletedEvent = EventEnvelope<ChannelDeletedPayload>

/** Event envelope for [ServerDeletedPayload]. */
typealias ServerDeletedEvent = EventEnvelope<ServerDeletedPayload>

/** Event envelope for [PasswordRecoveryRequestedPayload]. */
typealias PasswordRecoveryRequestedEvent = EventEnvelope<PasswordRecoveryRequestedPayload>

/** Event envelope for [ChannelStateDeletedPayload]. */
typealias ChannelStateDeletedEvent = EventEnvelope<ChannelStateDeletedPayload>

/** Event envelope for [ServerStateDeletedPayload]. */
typealias ServerStateDeletedEvent = EventEnvelope<ServerStateDeletedPayload>
