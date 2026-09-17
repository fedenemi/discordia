package org.discordia.notifications.config

import jakarta.mail.internet.InternetAddress
import jakarta.validation.constraints.AssertTrue
import java.net.URI
import java.time.Duration
import org.discordia.notifications.contract.Base64Url
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

/** Validated delivery, link, lease, and dedicated envelope-key settings for recovery email. */
@ConfigurationProperties("discordia.recovery-email")
@Validated
class RecoveryEmailProperties(
    /** Keeps delivery inactive until DIS-114 supplies the producer and shared secret. */
    val enabled: Boolean = false,
    val fromAddress: String = "",
    val recoveryLinkBaseUrl: String = "http://localhost:5173/password-recovery",
    val envelopeKeyId: String = "",
    /** Unpadded Base64URL-encoded 256-bit key; never log or expose this value. */
    val envelopeKey: String = "",
    val leaseDuration: Duration = Duration.ofSeconds(30),
) {
    /** Requires one syntactically valid mailbox without display-name or header injection syntax. */
    @AssertTrue(message = "Recovery email sender must be one valid mailbox")
    fun hasValidSender(): Boolean =
        !enabled ||
            runCatching {
                    val address = InternetAddress(fromAddress, true)
                    address.validate()
                    address.address == fromAddress
                }
                .getOrDefault(false)

    /** Requires a safe HTTP(S) client entry URL without pre-existing query or fragment data. */
    @AssertTrue(message = "Recovery link base URL must be an absolute HTTP(S) URL")
    fun hasValidRecoveryLinkBaseUrl(): Boolean =
        !enabled ||
            runCatching { URI.create(recoveryLinkBaseUrl) }
                .getOrNull()
                ?.let { uri ->
                    uri.isAbsolute &&
                        (uri.scheme == "http" || uri.scheme == "https") &&
                        !uri.host.isNullOrBlank() &&
                        uri.userInfo == null &&
                        uri.query == null &&
                        uri.fragment == null
                } == true

    /** Requires the identifier stored in the existing 128-character database column. */
    @AssertTrue(message = "Recovery envelope key ID must contain 1 to 128 safe characters")
    fun hasValidEnvelopeKeyId(): Boolean =
        !enabled || envelopeKeyId.length in 1..128 && envelopeKeyId.none(Char::isISOControl)

    /** Requires exactly 256 secret bits using the event contract's canonical encoding. */
    @AssertTrue(message = "Recovery envelope key must be 32 bytes of unpadded Base64URL")
    fun hasValidEnvelopeKey(): Boolean =
        !enabled || runCatching { Base64Url.decode(envelopeKey, 32) }.isSuccess

    /** Bounds each attempt lease so a crash cannot appear current indefinitely. */
    @AssertTrue(message = "Recovery email lease must be between 1 second and 10 minutes")
    fun hasValidLeaseDuration(): Boolean =
        !enabled ||
            !leaseDuration.isNegative &&
                !leaseDuration.isZero &&
                leaseDuration >= Duration.ofSeconds(1) &&
                leaseDuration <= Duration.ofMinutes(10)
}
