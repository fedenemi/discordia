package org.discordia.notifications.controller

import com.fasterxml.jackson.annotation.JsonProperty
import java.util.UUID
import org.discordia.notifications.application.NotificationAlertState
import org.discordia.notifications.application.NotificationMutes
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.http.MediaType
import org.springframework.web.bind.annotation.*

/** Strict boolean body; the shared JSON configuration disables scalar coercion. */
data class NotificationMuteRequest(@param:JsonProperty(required = true) val muted: Boolean)

/** Caller identity is supplied only by Gateway; scope IDs never select another user's settings. */
@RestController
@Profile("!migration")
@ConditionalOnProperty(
    prefix = "discordia.channel-read",
    name = ["unread-enabled"],
    havingValue = "true",
)
@RequestMapping("/api/v1/notifications/servers")
class NotificationMuteController(private val mutes: NotificationMutes) {
    @PutMapping(
        path = ["/{server_id}/mute", "/{server_id}/channels/{channel_id}/mute"],
        consumes = [MediaType.APPLICATION_JSON_VALUE],
        produces = [MediaType.APPLICATION_JSON_VALUE],
    )
    fun setMute(
        @PathVariable("server_id") serverId: String,
        @PathVariable("channel_id", required = false) channelId: String?,
        @RequestHeader(name = "X-Discordia-User-Id", required = false) userId: String?,
        @RequestBody request: NotificationMuteRequest,
    ): NotificationAlertState =
        mutes.set(identity(userId), canonical(serverId), channelId?.let(::canonical), request.muted)

    private fun canonical(raw: String): UUID {
        val id = runCatching { UUID.fromString(raw) }.getOrNull()
        if (id == null || id.toString() != raw) throw MalformedServerUnreadRequestException()
        return id
    }

    private fun identity(raw: String?): UUID {
        if (raw == null) throw AuthenticationContextException()
        return try {
            canonical(raw)
        } catch (_: MalformedServerUnreadRequestException) {
            throw AuthenticationContextException()
        }
    }
}
