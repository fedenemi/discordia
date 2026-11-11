package org.discordia.notifications.controller

import com.fasterxml.jackson.annotation.JsonInclude
import java.util.UUID
import org.discordia.notifications.application.DependencyUnavailableException
import org.discordia.notifications.application.GetServerUnreadRequest
import org.discordia.notifications.application.NotificationAlertState
import org.discordia.notifications.application.ProjectionSynchronizationException
import org.discordia.notifications.application.ServerUnreadAccessDeniedException
import org.discordia.notifications.application.ServerUnreadHandler
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.http.ProblemDetail
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.bind.annotation.RestControllerAdvice
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

/** Public response containing only unread text-channel IDs for one server. */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ServerUnreadResponse(
    val serverId: UUID,
    val hasUnread: Boolean,
    val unreadChannelIds: List<UUID>,
    @get:JsonInclude(JsonInclude.Include.NON_NULL) val alertState: NotificationAlertState? = null,
    @get:JsonInclude(JsonInclude.Include.NON_NULL)
    val mentionState: org.discordia.notifications.application.MentionState? = null,
)

/** HTTP boundary for the per-server unread snapshot operation. */
@RestController
@Profile("!migration")
@ConditionalOnProperty(
    prefix = "discordia.channel-read",
    name = ["unread-enabled"],
    havingValue = "true",
)
@RequestMapping("/api/v1/notifications")
class ServerUnreadController(
    private val handler: ServerUnreadHandler,
    private val objectMapper: ObjectMapper = ObjectMapper(),
) {

    @GetMapping(
        path = ["/servers/{server_id}/unread"],
        produces = [MediaType.APPLICATION_JSON_VALUE],
    )
    fun getUnread(
        @PathVariable("server_id") rawServerId: String,
        @RequestParam(name = "include_alert_state", defaultValue = "false")
        includeAlertState: Boolean = false,
        @RequestParam(name = "include_mentions", defaultValue = "false")
        includeMentions: Boolean = false,
        @RequestHeader(name = TRUSTED_USER_ID_HEADER, required = false) rawTrustedUserId: String?,
    ): ResponseEntity<ByteArray> {
        val serverId = parseCanonicalServerId(rawServerId)
        val userId = parseTrustedUserId(rawTrustedUserId)
        val snapshot =
            handler.getUnread(
                GetServerUnreadRequest(userId, serverId, includeAlertState, includeMentions)
            )

        if (
            snapshot.unreadChannelIds.size > MAX_UNREAD_CHANNEL_IDS ||
                (snapshot.mentionState?.channelSequences?.size ?: 0) > MAX_UNREAD_CHANNEL_IDS
        ) {
            throw SnapshotScopeTooLargeException()
        }
        val response =
            ServerUnreadResponse(
                serverId = snapshot.serverId,
                hasUnread = snapshot.hasUnread,
                unreadChannelIds = snapshot.unreadChannelIds,
                alertState = snapshot.alertState,
                mentionState = snapshot.mentionState,
            )
        val body = objectMapper.writeValueAsBytes(response)
        if (body.size > MAX_SNAPSHOT_BYTES) {
            throw SnapshotScopeTooLargeException()
        }
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(body)
    }

    private fun parseCanonicalServerId(raw: String): UUID {
        val serverId =
            runCatching { UUID.fromString(raw) }
                .getOrElse { throw MalformedServerUnreadRequestException() }
        if (serverId.toString() != raw) {
            throw MalformedServerUnreadRequestException()
        }
        return serverId
    }

    private fun parseTrustedUserId(raw: String?): UUID {
        val value = raw?.takeIf { it.isNotBlank() } ?: throw AuthenticationContextException()
        val userId =
            runCatching { UUID.fromString(value) }.getOrNull()
                ?: throw AuthenticationContextException()
        if (userId.toString() != value) {
            throw AuthenticationContextException()
        }
        return userId
    }

    companion object {
        const val TRUSTED_USER_ID_HEADER = "X-Discordia-User-Id"
    }
}

/** Maps unread failures to sanitized Problem Details. */
@RestControllerAdvice(
    assignableTypes =
        [
            ServerUnreadController::class,
            NotificationMuteController::class,
            NotificationHistoryController::class,
            PushController::class,
        ]
)
@Profile("!migration")
class ServerUnreadErrorHandling {
    @ExceptionHandler(MalformedServerUnreadRequestException::class)
    fun malformed(): ProblemDetail = problem(HttpStatus.BAD_REQUEST, "Malformed request")

    @ExceptionHandler(AuthenticationContextException::class)
    fun unauthenticated(): ProblemDetail =
        problem(HttpStatus.UNAUTHORIZED, "Authentication required")

    @ExceptionHandler(SnapshotScopeTooLargeException::class)
    fun snapshotTooLarge(): ProblemDetail =
        problem(
            HttpStatus.SERVICE_UNAVAILABLE,
            "Unread snapshot is temporarily too large",
            "snapshot_scope_too_large",
        )

    @ExceptionHandler(
        ServerUnreadAccessDeniedException::class,
        org.discordia.notifications.application.ChannelNotFoundException::class,
    )
    fun notFound(): ProblemDetail = problem(HttpStatus.NOT_FOUND, "Server not found")

    @ExceptionHandler(
        DependencyUnavailableException::class,
        ProjectionSynchronizationException::class,
    )
    fun unavailable(): ProblemDetail =
        problem(HttpStatus.SERVICE_UNAVAILABLE, "Dependency unavailable")

    private fun problem(status: HttpStatus, title: String, code: String? = null): ProblemDetail =
        ProblemDetail.forStatusAndDetail(status, title).also {
            it.title = title
            it.detail = title
            code?.let { value -> it.setProperty("code", value) }
        }
}

/** Stable retryable failure when the complete authoritative snapshot exceeds its wire bounds. */
class SnapshotScopeTooLargeException :
    RuntimeException("Unread snapshot exceeds its contract bound")

/** Raised when the public server path is not a canonical UUID. */
class MalformedServerUnreadRequestException : RuntimeException("Malformed request")

private const val MAX_UNREAD_CHANNEL_IDS = 10_000
private const val MAX_SNAPSHOT_BYTES = 512 * 1024
