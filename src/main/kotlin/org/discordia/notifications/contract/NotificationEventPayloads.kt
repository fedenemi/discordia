package org.discordia.notifications.contract

import java.time.Instant
import java.util.UUID
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class MessageCreatedPayload(
    val serverId: UUID,
    val channelId: UUID,
    val messageId: UUID,
    val authorId: UUID,
    val sequence: Long,
    val createdAt: Instant,
)

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class MembershipChangedPayload(
    val serverId: UUID,
    val userId: UUID,
    val membershipId: UUID,
    val present: Boolean,
    val accessVersion: Long,
    val actorId: UUID,
    val changedAt: Instant,
)

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ChannelDeletedPayload(
    val serverId: UUID,
    val channelId: UUID,
    val accessVersion: Long,
    val requestedAt: Instant,
)

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class PasswordRecoveryRequestedPayload(
    val userId: UUID,
    val resetId: UUID,
    val expiresAt: Instant,
    val protectedEnvelope: ProtectedRecoveryEnvelope,
)

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ChannelStateDeletedPayload(
    val serverId: UUID,
    val channelId: UUID,
    val sourceEventId: UUID,
    val completedAt: Instant,
)

typealias MessageCreated = MessageCreatedPayload

typealias MembershipChanged = MembershipChangedPayload

typealias ChannelDeleted = ChannelDeletedPayload

typealias PasswordRecoveryRequested = PasswordRecoveryRequestedPayload

typealias ChannelStateDeleted = ChannelStateDeletedPayload
