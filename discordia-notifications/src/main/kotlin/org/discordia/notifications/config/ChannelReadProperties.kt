package org.discordia.notifications.config

import jakarta.validation.constraints.AssertTrue
import jakarta.validation.constraints.Max
import jakarta.validation.constraints.Min
import jakarta.validation.constraints.NotBlank
import java.net.URI
import java.time.Duration
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

/** Runtime settings for the authenticated channel-read workflow and bounded dependencies. */
@ConfigurationProperties("discordia.channel-read")
@Validated
class ChannelReadProperties(
    /** Keeps the endpoint disabled until the upstream contracts are available. */
    val enabled: Boolean = false,
    /** Keeps the server unread snapshot disabled until its upstream contract is available. */
    val unreadEnabled: Boolean = false,
    @field:NotBlank val serversBaseUrl: String = "http://servers:8000",
    @field:NotBlank val communicationsBaseUrl: String = "http://communications:8000",
    @field:NotBlank val serversAccessPath: String = "/internal/v1/channel-access-decisions",
    @field:NotBlank
    val communicationsSequencePath: String = "/internal/v1/channel-sequence-validations",
    val connectTimeout: Duration = Duration.ofSeconds(2),
    val responseTimeout: Duration = Duration.ofSeconds(2),
    /** Overall deadline for collecting a complete paged server visibility snapshot. */
    val unreadDeadline: Duration = Duration.ofSeconds(4),
    @field:Min(1) @field:Max(1_048_576) val maxResponseBytes: Int = 16 * 1024,
    @field:NotBlank val serviceAuthHeader: String = "X-Service-Authorization",
    /** Credential used for configured internal provider calls. */
    val serviceCredential: String = "",
    /** Attempts per provider read, counting the first one; 1 turns retries off. */
    @field:Min(1) @field:Max(10) val retryMaxAttempts: Int = 3,
    /** Upper bound of the wait before the first retry; it doubles for each later retry. */
    val retryInitialBackoff: Duration = Duration.ofMillis(100),
    /** Largest upper bound a retry wait can grow to. */
    val retryMaxBackoff: Duration = Duration.ofSeconds(1),
    /** Consecutive transient failures that open one provider's circuit breaker. */
    @field:Min(1) @field:Max(1_000) val breakerFailureThreshold: Int = 5,
    /** Time an open breaker rejects calls before it lets one trial call through. */
    val breakerOpenDuration: Duration = Duration.ofSeconds(10),
) {
    /** Returns whether both configured service URLs are absolute HTTP(S) URLs without user info. */
    @AssertTrue(message = "Channel-read dependency URLs must be absolute HTTP(S) URLs")
    fun hasValidDependencyUrls(): Boolean =
        isValidBaseUrl(serversBaseUrl) && isValidBaseUrl(communicationsBaseUrl)

    /** Returns whether configured internal endpoint paths are absolute, query-free paths. */
    @AssertTrue(message = "Channel-read dependency paths must be absolute paths")
    fun hasValidDependencyPaths(): Boolean =
        isValidPath(serversAccessPath) && isValidPath(communicationsSequencePath)

    /** Returns whether the connect timeout can be represented by HttpClient. */
    @AssertTrue(message = "Channel-read connect timeout must be positive")
    fun hasPositiveConnectTimeout(): Boolean = isUsableTimeout(connectTimeout)

    /** Returns whether the response timeout can be represented by HttpClient. */
    @AssertTrue(message = "Channel-read response timeout must be positive")
    fun hasPositiveResponseTimeout(): Boolean = isUsableTimeout(responseTimeout)

    /** Returns whether the complete unread visibility operation has a usable deadline. */
    @AssertTrue(message = "Channel-read unread deadline must be positive")
    fun hasPositiveUnreadDeadline(): Boolean = isUsableTimeout(unreadDeadline)

    /** Returns whether retry waits are positive and the first one does not exceed the largest. */
    @AssertTrue(message = "Channel-read retry backoff must be positive and ordered")
    fun hasValidRetryBackoff(): Boolean =
        isUsableTimeout(retryInitialBackoff) && retryMaxBackoff >= retryInitialBackoff

    /** Returns whether an open circuit breaker waits a usable time before its trial call. */
    @AssertTrue(message = "Channel-read breaker open duration must be positive")
    fun hasPositiveBreakerOpenDuration(): Boolean = isUsableTimeout(breakerOpenDuration)

    /** Requires a safe provider credential for either enabled request-time workflow. */
    @AssertTrue(message = "Channel-read service credential must be nonblank and CR/LF-free")
    fun hasValidServiceCredential(): Boolean =
        (!enabled && !unreadEnabled) ||
            serviceCredential.isNotBlank() &&
                !serviceCredential.contains('\r') &&
                !serviceCredential.contains('\n')

    /** Prevents malformed or multi-line header names from reaching the HTTP client. */
    @AssertTrue(message = "Channel-read service auth header must be an HTTP token")
    fun hasValidServiceAuthHeader(): Boolean = HTTP_TOKEN_PATTERN.matches(serviceAuthHeader)

    private fun isValidBaseUrl(value: String): Boolean =
        runCatching { URI.create(value) }
            .getOrNull()
            ?.let { uri ->
                uri.isAbsolute &&
                    (uri.scheme == "http" || uri.scheme == "https") &&
                    !uri.host.isNullOrBlank() &&
                    uri.userInfo == null &&
                    uri.query == null &&
                    uri.fragment == null
            } == true

    private fun isValidPath(value: String): Boolean =
        value.startsWith("/") &&
            !value.startsWith("//") &&
            !value.contains('?') &&
            !value.contains('#')

    private fun isUsableTimeout(value: Duration): Boolean =
        !value.isZero &&
            !value.isNegative &&
            runCatching { value.toMillis() > 0 }.getOrDefault(false)

    private companion object {
        val HTTP_TOKEN_PATTERN = Regex("^[!#$%&'*+\\-.^_`|~0-9A-Za-z]+$")
    }
}
