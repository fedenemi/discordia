package org.discordia.notifications.controller

import jakarta.servlet.http.HttpServletResponse
import java.util.UUID
import org.discordia.notifications.application.GetNotificationHistory
import org.discordia.notifications.application.NotificationHistoryCursorException
import org.discordia.notifications.application.NotificationHistoryPage
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.http.HttpStatus
import org.springframework.http.ProblemDetail
import org.springframework.web.bind.annotation.*

/** Metadata reads use Gateway identity only and never create a read-progress mutation. */
@RestController
@Profile("!migration")
@ConditionalOnProperty(
    prefix = "discordia.channel-read",
    name = ["unread-enabled"],
    havingValue = "true",
)
class NotificationHistoryController(private val history: GetNotificationHistory) {
    @GetMapping("/api/v1/notifications/history")
    fun getHistory(
        @RequestHeader(name = "X-Discordia-User-Id", required = false) user: String?,
        @RequestParam(name = "limit", defaultValue = "25") limit: String,
        @RequestParam(name = "cursor", required = false) cursor: String?,
        response: HttpServletResponse,
    ): NotificationHistoryPage {
        response.setHeader("Cache-Control", "no-store")
        val identity =
            try {
                canonical(user ?: throw AuthenticationContextException())
            } catch (_: MalformedServerUnreadRequestException) {
                throw AuthenticationContextException()
            }
        if (!Regex("[1-9][0-9]?").matches(limit) || limit.toInt() !in 1..50)
            throw MalformedServerUnreadRequestException()
        return history.get(identity, limit.toInt(), cursor?.let(::canonical))
    }

    private fun canonical(raw: String): UUID {
        val parsed = runCatching { UUID.fromString(raw) }.getOrNull()
        if (parsed == null || parsed.toString() != raw)
            throw MalformedServerUnreadRequestException()
        return parsed
    }
}

/** Unknown, foreign and expired cursors are deliberately indistinguishable. */
@RestControllerAdvice
class NotificationHistoryErrorHandling {
    @ExceptionHandler(NotificationHistoryCursorException::class)
    fun unavailableCursor(): ProblemDetail =
        ProblemDetail.forStatusAndDetail(
                HttpStatus.UNPROCESSABLE_ENTITY,
                "History cursor is unavailable",
            )
            .also { it.title = "History cursor is unavailable" }
}
