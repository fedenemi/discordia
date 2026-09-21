package org.discordia.notifications.config

import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import org.springframework.stereotype.Component
import org.springframework.web.filter.OncePerRequestFilter

/** Rejects public API traffic that bypasses Kong while leaving health probes public. */
@Component
class GatewayServiceAuthFilter(private val properties: GatewayServiceAuthProperties) :
    OncePerRequestFilter() {

    override fun shouldNotFilter(request: HttpServletRequest): Boolean =
        !properties.enabled || !request.requestURI.startsWith("/api/v1/")

    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val submitted = request.getHeader(properties.headerName)
        if (submitted != null && credentialsMatch(submitted, properties.credential)) {
            filterChain.doFilter(request, response)
            return
        }

        response.status = HttpServletResponse.SC_UNAUTHORIZED
        response.contentType = "application/json"
        response.characterEncoding = StandardCharsets.UTF_8.name()
        response.setHeader("Cache-Control", "no-store")
        response.writer.write(
            "{\"code\":\"invalid_gateway\",\"message\":\"Request must use the API Gateway.\"}"
        )
    }

    private fun credentialsMatch(submitted: String, expected: String): Boolean =
        MessageDigest.isEqual(
            submitted.toByteArray(StandardCharsets.UTF_8),
            expected.toByteArray(StandardCharsets.UTF_8),
        )
}
