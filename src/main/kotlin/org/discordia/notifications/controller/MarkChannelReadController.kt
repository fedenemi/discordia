package org.discordia.notifications.controller

import java.util.UUID
import org.discordia.notifications.application.ChannelAccessDeniedException
import org.discordia.notifications.application.ChannelNotFoundException
import org.discordia.notifications.application.DependencyUnavailableException
import org.discordia.notifications.application.MarkChannelReadCommand
import org.discordia.notifications.application.MarkChannelReadHandler
import org.discordia.notifications.application.ProjectionSynchronizationException
import org.discordia.notifications.application.ReadStateConflictException
import org.discordia.notifications.contract.DecimalStringLongDeserializer
import org.discordia.notifications.contract.DecimalStringLongSerializer
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.http.ProblemDetail
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PutMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.bind.annotation.RestControllerAdvice
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonDeserialize
import tools.jackson.databind.annotation.JsonNaming
import tools.jackson.databind.annotation.JsonSerialize

/** Strict public body for advancing one channel's read cutoff. */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class MarkChannelReadRequest(
    @field:JsonSerialize(using = DecimalStringLongSerializer::class)
    @field:JsonDeserialize(using = DecimalStringLongDeserializer::class)
    val sequence: Long
)

/** Effective read progress returned by the per-channel mark-read contract. */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class MarkChannelReadResponse(
    val serverId: UUID,
    val channelId: UUID,
    @field:JsonSerialize(using = DecimalStringLongSerializer::class) val readSequence: Long,
)

/** HTTP boundary for the DIS-143 per-channel mark-read operation. */
@RestController
@Profile("!migration")
@ConditionalOnProperty(prefix = "discordia.channel-read", name = ["enabled"], havingValue = "true")
@RequestMapping("/api/v1/notifications")
class MarkChannelReadController(private val handler: MarkChannelReadHandler) {

    @PutMapping(
        path = ["/servers/{server_id}/channels/{channel_id}/read-progress"],
        consumes = [MediaType.APPLICATION_JSON_VALUE],
        produces = [MediaType.APPLICATION_JSON_VALUE],
    )
    fun markRead(
        @PathVariable("server_id") rawServerId: String,
        @PathVariable("channel_id") rawChannelId: String,
        @RequestHeader(name = TRUSTED_USER_ID_HEADER, required = false) rawTrustedUserId: String?,
        @RequestBody request: MarkChannelReadRequest,
    ): ResponseEntity<MarkChannelReadResponse> {
        val serverId = parseCanonicalUuid(rawServerId)
        val channelId = parseCanonicalUuid(rawChannelId)
        val userId = parseTrustedUserId(rawTrustedUserId)

        val result =
            handler.markRead(
                MarkChannelReadCommand(
                    userId = userId,
                    serverId = serverId,
                    channelId = channelId,
                    sequence = request.sequence,
                )
            )

        return ResponseEntity.ok(
            MarkChannelReadResponse(
                serverId = serverId,
                channelId = channelId,
                readSequence = result.effectiveReadSequence,
            )
        )
    }

    private fun parseCanonicalUuid(raw: String): UUID {
        val uuid =
            runCatching { UUID.fromString(raw) }
                .getOrElse { throw MalformedMarkChannelReadRequestException() }
        if (uuid.toString() != raw) {
            throw MalformedMarkChannelReadRequestException()
        }
        return uuid
    }

    private fun parseTrustedUserId(raw: String?): UUID {
        val value = raw?.takeIf { it.isNotBlank() } ?: throw AuthenticationContextException()
        val uuid =
            runCatching { UUID.fromString(value) }.getOrNull()
                ?: throw AuthenticationContextException()
        if (uuid.toString() != value) {
            throw AuthenticationContextException()
        }
        return uuid
    }

    companion object {
        const val TRUSTED_USER_ID_HEADER = "X-Discordia-User-Id"
    }
}

/** Maps mark-read failures to sanitized Problem Details. */
@RestControllerAdvice(assignableTypes = [MarkChannelReadController::class])
class MarkChannelReadErrorHandling {
    @ExceptionHandler(MalformedMarkChannelReadRequestException::class)
    fun malformed(): ProblemDetail = problem(HttpStatus.BAD_REQUEST, "Malformed request")

    @ExceptionHandler(AuthenticationContextException::class)
    fun unauthenticated(): ProblemDetail =
        problem(HttpStatus.UNAUTHORIZED, "Authentication required")

    @ExceptionHandler(ChannelAccessDeniedException::class, ChannelNotFoundException::class)
    fun notFound(): ProblemDetail = problem(HttpStatus.NOT_FOUND, "Channel not found")

    @ExceptionHandler(ReadStateConflictException::class)
    fun conflict(): ProblemDetail = problem(HttpStatus.CONFLICT, "Read state conflict")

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

/** Raised when the public path or request shape is not canonical. */
class MalformedMarkChannelReadRequestException : RuntimeException("Malformed request")

/** Raised when Gateway did not provide a canonical trusted user identity. */
class AuthenticationContextException : RuntimeException("Authentication required")
