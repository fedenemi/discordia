package org.discordia.notifications.config

import jakarta.validation.constraints.AssertTrue
import java.net.URI
import java.time.Duration
import org.discordia.notifications.integration.FcmServiceAccount
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

/**
 * Push delivery settings.
 *
 * `enabled` gates the HTTP routes, the recording of new push work and the FCM worker together, so a
 * deployment can roll back by switching one value. Only `enabled` and the service-account secret
 * are deployment variables; the provider URL and timeouts exist so tests can point the adapter at a
 * local stub and so every external call has an explicit bound.
 */
@ConfigurationProperties("discordia.push")
@Validated
class PushProperties(
    val enabled: Boolean = false,
    /**
     * Base64 of the Firebase service-account JSON. Runtime-only secret: anyone holding it can send
     * notifications to every registered device of the project. Never log or echo it.
     */
    val serviceAccountBase64: String = "",
    val fcmBaseUrl: String = "https://fcm.googleapis.com",
    val connectTimeout: Duration = Duration.ofSeconds(2),
    val requestTimeout: Duration = Duration.ofSeconds(5),
) {
    /** The credential must decode to a usable service account whenever delivery is enabled. */
    @AssertTrue(message = "FCM service account must be a Base64 Firebase service-account JSON")
    fun hasValidServiceAccount(): Boolean =
        !enabled || runCatching { FcmServiceAccount.parse(serviceAccountBase64) }.isSuccess

    /** Requires HTTPS, except loopback HTTP used by local provider stubs. */
    @AssertTrue(message = "FCM base URL must be an absolute HTTPS URL")
    fun hasValidFcmBaseUrl(): Boolean = !enabled || FcmServiceAccount.isAllowedEndpoint(fcmBaseUrl)

    /** Keeps every provider call bounded so one slow request cannot stall the worker. */
    @AssertTrue(message = "Push timeouts must be between 100 ms and 30 seconds")
    fun hasValidTimeouts(): Boolean =
        listOf(connectTimeout, requestTimeout).all {
            it >= Duration.ofMillis(100) && it <= Duration.ofSeconds(30)
        }

    /** Never includes the credential, even when Spring reports a binding failure. */
    override fun toString(): String = "PushProperties(enabled=$enabled, fcmBaseUrl=$fcmBaseUrl)"

    internal fun fcmBaseUri(): URI = URI.create(fcmBaseUrl.trimEnd('/'))
}
