package org.discordia.notifications.config

import jakarta.validation.constraints.AssertTrue
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

/** Runtime-only credential required on traffic forwarded by the API Gateway. */
@ConfigurationProperties("discordia.gateway-service-auth")
@Validated
data class GatewayServiceAuthProperties(
    val enabled: Boolean = false,
    val headerName: String = "X-Discordia-Gateway-Authorization",
    val credential: String = "",
) {
    /** Prevents an unsafe value from being interpreted as an HTTP header name. */
    @AssertTrue(message = "Gateway service-auth header name is invalid")
    fun hasSafeHeaderName(): Boolean =
        headerName.isNotEmpty() &&
            headerName.all { character ->
                character.isLetterOrDigit() || character in "!#$%&'*+-.^_`|~"
            }

    /** Production enables this boundary and must provide its credential. */
    @AssertTrue(message = "Gateway service-auth credential is required when enabled")
    fun hasCredentialWhenEnabled(): Boolean = !enabled || credential.isNotEmpty()

    override fun toString(): String =
        "GatewayServiceAuthProperties(enabled=$enabled, headerName=$headerName, credential=********)"
}
