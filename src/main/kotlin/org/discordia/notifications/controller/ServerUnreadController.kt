package org.discordia.notifications.controller

import java.util.UUID
import org.discordia.notifications.application.DependencyUnavailableException
import org.discordia.notifications.application.GetServerUnreadRequest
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
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.bind.annotation.RestControllerAdvice
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

/** Public response containing only unread text-channel IDs for one server. */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ServerUnreadResponse(
    val serverId: UUID,
    val hasUnread: Boolean,
    val unreadChannelIds: List<UUID>,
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
class ServerUnreadController(private val handler: ServerUnreadHandler) {

    @GetMapping(
        path = ["/servers/{server_id}/unread"],
        produces = [MediaType.APPLICATION_JSON_VALUE],
    )
    fun getUnread(
        @PathVariable("server_id") rawServerId: String,
        @RequestHeader(name = TRUSTED_USER_ID_HEADER, required = false) rawTrustedUserId: String?,
    ): ResponseEntity<ServerUnreadResponse> {
        val serverId = parseCanonicalServerId(rawServerId)
        val userId = parseTrustedUserId(rawTrustedUserId)
        val snapshot = handler.getUnread(GetServerUnreadRequest(userId, serverId))

        return ResponseEntity.ok(
            ServerUnreadResponse(
                serverId = snapshot.serverId,
                hasUnread = snapshot.hasUnread,
                unreadChannelIds = snapshot.unreadChannelIds,
            )
        )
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
@RestControllerAdvice(assignableTypes = [ServerUnreadController::class])
@Profile("!migration")
class ServerUnreadErrorHandling {
    @ExceptionHandler(MalformedServerUnreadRequestException::class)
    fun malformed(): ProblemDetail = problem(HttpStatus.BAD_REQUEST, "Malformed request")

    @ExceptionHandler(AuthenticationContextException::class)
    fun unauthenticated(): ProblemDetail =
        problem(HttpStatus.UNAUTHORIZED, "Authentication required")

    @ExceptionHandler(ServerUnreadAccessDeniedException::class)
    fun notFound(): ProblemDetail = problem(HttpStatus.NOT_FOUND, "Server not found")

    @ExceptionHandler(
        DependencyUnavailableException::class,
        ProjectionSynchronizationException::class,
    )
    fun unavailable(): ProblemDetail =
        problem(HttpStatus.SERVICE_UNAVAILABLE, "Dependency unavailable")

    private fun problem(status: HttpStatus, title: String): ProblemDetail =
        ProblemDetail.forStatusAndDetail(status, title).also {
            it.title = title
            it.detail = title
        }
}

/** Raised when the public server path is not a canonical UUID. */
class MalformedServerUnreadRequestException : RuntimeException("Malformed request")
