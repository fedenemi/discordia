package org.discordia.notifications.model

import jakarta.persistence.Column
import jakarta.persistence.EmbeddedId
import jakarta.persistence.Entity
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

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
        private val ZERO_UUID: UUID = UUID(0, 0)
    }
}
