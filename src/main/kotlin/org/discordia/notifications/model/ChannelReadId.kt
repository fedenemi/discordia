package org.discordia.notifications.model

import jakarta.persistence.Column
import jakarta.persistence.Embeddable
import java.io.Serializable
import java.util.UUID

/**
 * Composite identifier for a membership's read position in a channel.
 *
 * @property membershipId membership whose position is tracked.
 * @property channelId channel in which the position applies.
 */
@Embeddable
data class ChannelReadId(
    @field:Column(name = "membership_id", nullable = false, columnDefinition = "uuid")
    var membershipId: UUID = ZERO_UUID,
    @field:Column(name = "channel_id", nullable = false, columnDefinition = "uuid")
    var channelId: UUID = ZERO_UUID,
) : Serializable {
    companion object {
        /** Placeholder required by JPA's no-argument construction path. */
        private val ZERO_UUID: UUID = UUID(0, 0)
    }
}
