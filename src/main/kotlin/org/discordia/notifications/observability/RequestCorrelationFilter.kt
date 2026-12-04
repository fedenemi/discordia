package org.discordia.notifications.observability

import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import java.util.concurrent.TimeUnit
import org.slf4j.LoggerFactory
import org.slf4j.event.Level
import org.springframework.core.Ordered
import org.springframework.stereotype.Component
import org.springframework.web.filter.OncePerRequestFilter
import org.springframework.web.servlet.HandlerMapping

/**
 * Binds the request id for the whole request, returns it to the caller and writes one completion
 * line per request.
 *
 * The line names the matched route template instead of the raw path, so no client-chosen value
 * reaches the logs. Health probes are logged at debug because they run every few seconds.
 */
@Component
class RequestCorrelationFilter : OncePerRequestFilter(), Ordered {

    /**
     * Runs before every application filter, so a rejected request also carries the id, and after
     * Spring's HTTP observation filter, so the completion line carries the active trace ids.
     */
    override fun getOrder(): Int = Ordered.HIGHEST_PRECEDENCE + 10

    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val requestId = RequestCorrelation.accepted(request.getHeader(RequestCorrelation.HEADER))
        response.setHeader(RequestCorrelation.HEADER, requestId)
        val startedAtNanos = System.nanoTime()
        RequestCorrelation.bound(requestId) {
            var failed = true
            try {
                filterChain.doFilter(request, response)
                failed = false
            } finally {
                val status =
                    if (failed) HttpServletResponse.SC_INTERNAL_SERVER_ERROR else response.status
                logCompletion(request, status, startedAtNanos)
            }
        }
    }

    private fun logCompletion(request: HttpServletRequest, status: Int, startedAtNanos: Long) {
        val route =
            request.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE) as? String
                ?: UNMATCHED_ROUTE
        val level =
            when {
                route in PROBE_ROUTES -> Level.DEBUG
                status >= HttpServletResponse.SC_INTERNAL_SERVER_ERROR -> Level.ERROR
                else -> Level.INFO
            }
        log.atLevel(level)
            .addKeyValue("method", request.method)
            .addKeyValue("route", route)
            .addKeyValue("status", status)
            .addKeyValue(
                "duration_ms",
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAtNanos),
            )
            .log("HTTP request completed")
    }

    private companion object {
        private val log = LoggerFactory.getLogger(RequestCorrelationFilter::class.java)
        private const val UNMATCHED_ROUTE = "unmatched"
        private val PROBE_ROUTES = setOf("/livez", "/readyz")
    }
}
