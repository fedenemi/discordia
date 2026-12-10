package org.discordia.notifications.config

import org.discordia.notifications.application.UnreadPublicationCapacityException
import org.springframework.context.annotation.Profile
import org.springframework.http.HttpStatus
import org.springframework.http.ProblemDetail
import org.springframework.http.converter.HttpMessageNotReadableException
import org.springframework.web.HttpMediaTypeNotSupportedException
import org.springframework.web.bind.MethodArgumentNotValidException
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.RestControllerAdvice

/** Maps input errors to sanitized RFC 9457 responses without exposing parser internals. */
@RestControllerAdvice
@Profile("!migration")
class SafeErrorHandling {

    /** Returns a generic bad-request problem for unreadable JSON. */
    @ExceptionHandler(HttpMessageNotReadableException::class)
    fun malformedJson(): ProblemDetail = problem(HttpStatus.BAD_REQUEST, "Malformed request")

    /** Returns a generic bad-request problem for bean-validation failures. */
    @ExceptionHandler(MethodArgumentNotValidException::class)
    fun invalidRequest(): ProblemDetail = problem(HttpStatus.BAD_REQUEST, "Invalid request")

    /** Returns a generic problem for unsupported request content types. */
    @ExceptionHandler(HttpMediaTypeNotSupportedException::class)
    fun unsupportedMediaType(): ProblemDetail =
        problem(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Unsupported media type")

    /** Returns a retryable, sanitized response when durable unread-scope admission is full. */
    @ExceptionHandler(UnreadPublicationCapacityException::class)
    fun unreadPublicationCapacity(): ProblemDetail =
        problem(HttpStatus.SERVICE_UNAVAILABLE, "Notification state is temporarily unavailable")

    /** Builds a sanitized problem response with matching title and detail. */
    private fun problem(status: HttpStatus, title: String): ProblemDetail =
        ProblemDetail.forStatusAndDetail(status, title).also {
            it.title = title
            it.detail = title
        }
}
