package org.discordia.notifications.model

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.Id
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

/**
 * Persisted high-water mark for message activity in a channel.
 *
 * @property channelId channel represented by this row.
 * @property serverId server that owns the channel.
 * @property latestMessageSequence greatest message sequence processed for the channel.
 * @property latestMessageAt creation time of the message at the high-water mark.
 * @property deleted whether the channel has been tombstoned.
 * @property deletedAt instant at which the channel was tombstoned, when applicable.
 * @property deletionEventId event that requested deletion, when applicable.
 */
@Entity
@Table(name = "channel_activity")
class ChannelActivity(
    @field:Id
    @field:Column(name = "channel_id", nullable = false, columnDefinition = "uuid")
    var channelId: UUID = ZERO_UUID,
    @field:Column(name = "server_id", nullable = false, columnDefinition = "uuid")
    var serverId: UUID = ZERO_UUID,
    @field:Column(name = "latest_message_sequence", nullable = false)
    var latestMessageSequence: Long = 0,
    @field:Column(name = "latest_message_at") var latestMessageAt: Instant? = null,
    @field:Column(name = "is_deleted", nullable = false) var deleted: Boolean = false,
    @field:Column(name = "deleted_at") var deletedAt: Instant? = null,
    @field:Column(name = "deletion_event_id", columnDefinition = "uuid")
    var deletionEventId: UUID? = null,
) {
    companion object {
        /** Placeholder required by JPA's no-argument construction path. */
        private val ZERO_UUID: UUID = UUID(0, 0)
    }
}
