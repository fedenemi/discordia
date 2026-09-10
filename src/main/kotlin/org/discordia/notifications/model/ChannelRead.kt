package org.discordia.notifications.model

import jakarta.persistence.Column
import jakarta.persistence.EmbeddedId
import jakarta.persistence.Entity
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

/**
 * Last read position of a membership within a channel.
 *
 * @property id membership-and-channel composite identifier.
 * @property serverId server that owns the channel and membership.
 * @property readSequence greatest message sequence observed by the membership.
 * @property readAt instant at which the read position was recorded.
 */
@Entity
@Table(name = "channel_reads")
class ChannelRead(
    @field:EmbeddedId var id: ChannelReadId = ChannelReadId(),
    @field:Column(name = "server_id", nullable = false, columnDefinition = "uuid")
    var serverId: UUID = ZERO_UUID,
    @field:Column(name = "read_sequence", nullable = false) var readSequence: Long = 0,
    @field:Column(name = "read_at", nullable = false) var readAt: Instant = Instant.EPOCH,
) {
    companion object {
        /** Placeholder required by JPA's no-argument construction path. */
        private val ZERO_UUID: UUID = UUID(0, 0)
    }
}
