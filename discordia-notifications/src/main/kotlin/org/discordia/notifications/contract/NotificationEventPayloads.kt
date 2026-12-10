package org.discordia.notifications.contract

import java.time.Instant
import java.util.UUID
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonDeserialize
import tools.jackson.databind.annotation.JsonNaming
import tools.jackson.databind.annotation.JsonSerialize

/**
 * Describes a newly created message whose sequence advances channel activity.
 *
 * @property serverId server that owns the channel.
 * @property channelId channel containing the message.
 * @property messageId identifier of the created message.
 * @property authorId user that authored the message.
 * @property sequence positive, monotonically increasing channel message sequence, encoded in JSON
 *   as a decimal string.
 * @property createdAt instant at which the message was created.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class MessageCreatedPayload(
    val serverId: UUID,
    val channelId: UUID,
    val messageId: UUID,
    val authorId: UUID,
    @field:JsonSerialize(using = DecimalStringLongSerializer::class)
    @field:JsonDeserialize(using = DecimalStringLongDeserializer::class)
    val sequence: Long,
    val createdAt: Instant,
)

/**
 * Describes the current membership state used to maintain notification read scopes.
 *
 * @property serverId server whose membership changed.
 * @property userId user represented by the membership.
 * @property membershipId stable membership identifier.
 * @property present whether the membership is currently active.
 * @property accessVersion monotonic version of the server access state.
 * @property actorId user or system actor that initiated the change.
 * @property changedAt instant at which the membership changed.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class MembershipChangedPayload(
    val serverId: UUID,
    val userId: UUID,
    val membershipId: UUID,
    val present: Boolean,
    val accessVersion: Long,
    val actorId: UUID,
    val changedAt: Instant,
) {
    init {
        require(accessVersion > 0) { "access_version must be positive" }
    }
}

/**
 * Requests deletion of notification-owned state for a channel.
 *
 * @property serverId server that owns the channel.
 * @property channelId channel whose state must be deleted.
 * @property accessVersion positive server access-state version associated with the deletion.
 * @property requestedAt instant at which deletion was requested.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ChannelDeletedPayload(
    val serverId: UUID,
    val channelId: UUID,
    val accessVersion: Long,
    val requestedAt: Instant,
) {
    init {
        require(accessVersion > 0) { "access_version must be positive" }
    }
}

/**
 * Requests terminal deletion of every Notifications projection owned by one server.
 *
 * @property serverId server whose notification state must be deleted.
 * @property accessVersion positive terminal access-state version assigned by Servers.
 * @property requestedByUserId staff user that confirmed the administrative deletion.
 * @property requestedAt instant at which Servers committed the terminal fence.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ServerDeletedPayload(
    val serverId: UUID,
    val accessVersion: Long,
    val requestedByUserId: UUID,
    val requestedAt: Instant,
) {
    init {
        require(accessVersion > 0) { "access_version must be positive" }
    }
}

/**
 * Requests delivery of a password-recovery email without exposing the protected message content.
 *
 * @property userId user that requested recovery.
 * @property resetId unique password-reset flow identifier.
 * @property expiresAt instant after which the recovery request is no longer valid.
 * @property protectedEnvelope encrypted recovery content and its cryptographic metadata.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class PasswordRecoveryRequestedPayload(
    val userId: UUID,
    val resetId: UUID,
    val expiresAt: Instant,
    val protectedEnvelope: ProtectedRecoveryEnvelope,
)

/**
 * Confirms that notification-owned state for a deleted channel has been removed.
 *
 * @property serverId server that owned the deleted channel.
 * @property channelId channel whose state was removed.
 * @property sourceEventId identifier of the [ChannelDeletedEvent] being acknowledged.
 * @property completedAt instant at which cleanup completed.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ChannelStateDeletedPayload(
    val serverId: UUID,
    val channelId: UUID,
    val sourceEventId: UUID,
    val completedAt: Instant,
)

/**
 * Confirms that every Notifications projection for a deleted server has been removed.
 *
 * @property serverId server whose notification state was removed.
 * @property sourceEventId identifier of the [ServerDeletedEvent] being acknowledged.
 * @property completedAt instant at which cleanup completed.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ServerStateDeletedPayload(
    val serverId: UUID,
    val sourceEventId: UUID,
    val completedAt: Instant,
)

/** Backward-compatible name for [MessageCreatedPayload]. */
typealias MessageCreated = MessageCreatedPayload

/** Backward-compatible name for [MembershipChangedPayload]. */
typealias MembershipChanged = MembershipChangedPayload

/** Backward-compatible name for [ChannelDeletedPayload]. */
typealias ChannelDeleted = ChannelDeletedPayload

/** Backward-compatible name for [ServerDeletedPayload]. */
typealias ServerDeleted = ServerDeletedPayload

/** Backward-compatible name for [PasswordRecoveryRequestedPayload]. */
typealias PasswordRecoveryRequested = PasswordRecoveryRequestedPayload

/** Backward-compatible name for [ChannelStateDeletedPayload]. */
typealias ChannelStateDeleted = ChannelStateDeletedPayload

/** Backward-compatible name for [ServerStateDeletedPayload]. */
typealias ServerStateDeleted = ServerStateDeletedPayload
