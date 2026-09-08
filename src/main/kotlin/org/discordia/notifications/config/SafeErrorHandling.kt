package org.discordia.notifications.config

import org.springframework.context.annotation.Profile
import org.springframework.http.HttpStatus
import org.springframework.http.ProblemDetail
import org.springframework.http.converter.HttpMessageNotReadableException
import org.springframework.web.HttpMediaTypeNotSupportedException
import org.springframework.web.bind.MethodArgumentNotValidException
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.RestControllerAdvice

@RestControllerAdvice
@Profile("!migration")
class SafeErrorHandling {

    @ExceptionHandler(HttpMessageNotReadableException::class)
    fun malformedJson(): ProblemDetail = problem(HttpStatus.BAD_REQUEST, "Malformed request")

    @ExceptionHandler(MethodArgumentNotValidException::class)
    fun invalidRequest(): ProblemDetail = problem(HttpStatus.BAD_REQUEST, "Invalid request")

    @ExceptionHandler(HttpMediaTypeNotSupportedException::class)
    fun unsupportedMediaType(): ProblemDetail =
        problem(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "Unsupported media type")

    private fun problem(status: HttpStatus, title: String): ProblemDetail =
        ProblemDetail.forStatusAndDetail(status, title).also {
            it.title = title
            it.detail = title
        }
}
