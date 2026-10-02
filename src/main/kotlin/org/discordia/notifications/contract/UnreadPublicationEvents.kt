package org.discordia.notifications.contract

import java.time.Instant
import java.util.UUID

/** Internal v1 invalidation fields; conditional scope validation belongs to the wire boundary. */
data class UnreadChangedPayload(
    val change: String,
    val serverId: UUID,
    val scopeEpoch: UUID,
    val scopeRevision: Long,
    val channelId: UUID? = null,
    val recipientUserId: UUID? = null,
    val membershipId: UUID? = null,
)

/** The four-field internal changed envelope, never a client unread snapshot. */
data class UnreadChangedEvent(
    val id: UUID,
    val type: String,
    val occurredAt: Instant,
    val payload: UnreadChangedPayload,
)

/** Source recovery metadata computed from one PostgreSQL snapshot. */
data class UnreadCheckpointPayload(
    val publisherEpoch: UUID,
    val heartbeatSeq: Long,
    val caughtUp: Boolean,
    val oldestPendingMs: Long,
)

/** Checkpoint ID and heartbeat sequence remain stable while its publication is retried. */
data class UnreadCheckpointEvent(
    val id: UUID,
    val type: String,
    val occurredAt: Instant,
    val payload: UnreadCheckpointPayload,
)
