package org.discordia.notifications.model

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.Id
import jakarta.persistence.Table
import jakarta.persistence.UniqueConstraint
import java.time.Instant
import java.util.UUID

/**
 * Durable outbox-style acknowledgement for completed channel-state deletion.
 *
 * @property eventId identifier of the acknowledgement event to publish.
 * @property channelId deleted channel being acknowledged.
 * @property serverId server that owned the channel.
 * @property publicationStatus current publication lifecycle state.
 * @property receivedAt instant at which cleanup finished and this acknowledgement became pending.
 * @property publishedAt instant at which the acknowledgement was published, if successful.
 * @property updatedAt instant of the most recent row update.
 */
@Entity
@Table(
    name = "channel_deletion_acks",
    uniqueConstraints =
        [
            UniqueConstraint(
                name = "uq_channel_deletion_acks_channel_server",
                columnNames = ["channel_id", "server_id"],
            )
        ],
)
class ChannelDeletionAck(
    @field:Id
    @field:Column(name = "event_id", nullable = false, columnDefinition = "uuid")
    var eventId: UUID = ZERO_UUID,
    @field:Column(name = "channel_id", nullable = false, columnDefinition = "uuid")
    var channelId: UUID = ZERO_UUID,
    @field:Column(name = "server_id", nullable = false, columnDefinition = "uuid")
    var serverId: UUID = ZERO_UUID,
    @field:Enumerated(EnumType.STRING)
    @field:Column(name = "publication_status", nullable = false, length = 32)
    var publicationStatus: ChannelDeletionAckStatus = ChannelDeletionAckStatus.pending,
    @field:Column(name = "received_at", nullable = false) var receivedAt: Instant = Instant.EPOCH,
    @field:Column(name = "published_at") var publishedAt: Instant? = null,
    @field:Column(name = "updated_at", nullable = false) var updatedAt: Instant = Instant.EPOCH,
) {
    companion object {
        /** Placeholder required by JPA's no-argument construction path. */
        private val ZERO_UUID: UUID = UUID(0, 0)
    }
}
