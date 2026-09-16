package org.discordia.notifications.controller

import java.util.UUID
import org.discordia.notifications.application.DependencyUnavailableException
import org.discordia.notifications.application.MarkAllReadCommand
import org.discordia.notifications.application.MarkAllReadHandler
import org.discordia.notifications.application.ProjectionSynchronizationException
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.http.HttpStatus
import org.springframework.http.ProblemDetail
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.bind.annotation.RestControllerAdvice

/** HTTP boundary for marking all currently accessible projected channel activity as read. */
@RestController
@Profile("!migration")
@ConditionalOnProperty(
    prefix = "discordia.channel-read",
    name = ["enabled", "unread-enabled"],
    havingValue = "true",
)
@RequestMapping("/api/v1/notifications")
class MarkAllReadController(private val handler: MarkAllReadHandler) {

    @PostMapping(path = ["/read-all"])
    fun markAll(
        @RequestHeader(name = MarkChannelReadController.TRUSTED_USER_ID_HEADER, required = false)
        rawTrustedUserId: String?
    ): ResponseEntity<Void> {
        handler.markAll(MarkAllReadCommand(parseTrustedUserId(rawTrustedUserId)))
        return ResponseEntity.noContent().build()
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
}

/** Maps global mark-all failures to sanitized Problem Details. */
@RestControllerAdvice(assignableTypes = [MarkAllReadController::class])
@Profile("!migration")
class MarkAllReadErrorHandling {
    @ExceptionHandler(AuthenticationContextException::class)
    fun unauthenticated(): ProblemDetail =
        problem(HttpStatus.UNAUTHORIZED, "Authentication required")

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
