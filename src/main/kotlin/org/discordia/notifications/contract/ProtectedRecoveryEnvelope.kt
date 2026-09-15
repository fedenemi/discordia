package org.discordia.notifications.contract

import java.util.Base64
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

/**
 * Encrypted password-recovery content safe for transport through the event bus.
 *
 * The constructor validates canonical, unpadded Base64URL encoding, a bounded key identifier, a
 * 96-bit nonce, and bounded ciphertext containing an authentication tag.
 *
 * @property version positive envelope-format version.
 * @property keyId identifier of the encryption key required to open the envelope.
 * @property nonce unpadded Base64URL-encoded 96-bit nonce.
 * @property ciphertext unpadded Base64URL-encoded ciphertext including its GCM tag.
 * @throws IllegalArgumentException if any field violates the envelope contract.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ProtectedRecoveryEnvelope(
    val version: Int,
    val keyId: String,
    val nonce: String,
    val ciphertext: String,
) {
    init {
        require(version > 0) { "Envelope version must be positive" }
        require(keyId.length in 1..128 && keyId.none(Char::isISOControl)) {
            "Envelope key ID must contain 1 to 128 safe characters"
        }
        Base64Url.decode(nonce, expectedLength = 12)
        val ciphertextLength = Base64Url.decode(ciphertext).size
        require(ciphertextLength in GCM_TAG_LENGTH..MAX_CIPHERTEXT_LENGTH) {
            "Envelope ciphertext length is invalid"
        }
    }

    companion object {
        /** AES-GCM authentication-tag length in bytes. */
        private const val GCM_TAG_LENGTH = 16

        /** Bound for the small recipient/token JSON plus the GCM authentication tag. */
        private const val MAX_CIPHERTEXT_LENGTH = 1024
    }
}

/** Canonical, unpadded Base64URL codec used by protected event fields. */
object Base64Url {
    /** Characters permitted by unpadded Base64URL encoding. */
    private val allowed = Regex("^[A-Za-z0-9_-]*$")

    /**
     * Decodes a canonical, unpadded Base64URL [value].
     *
     * @param expectedLength optional required decoded length in bytes.
     * @return decoded bytes.
     * @throws IllegalArgumentException if [value] is empty, padded, malformed, noncanonical, or has
     *   a length different from [expectedLength].
     */
    fun decode(value: String, expectedLength: Int? = null): ByteArray {
        require(value.isNotEmpty()) { "Base64URL value must not be empty" }
        require(!value.contains('=')) { "Base64URL padding is not allowed" }
        require(allowed.matches(value)) { "Malformed Base64URL value" }

        val decoded =
            runCatching { Base64.getUrlDecoder().decode(value) }
                .getOrElse { throw IllegalArgumentException("Malformed Base64URL value") }
        require(encode(decoded) == value) { "Base64URL value is not canonical" }
        if (expectedLength != null) {
            require(decoded.size == expectedLength) { "Base64URL value has an invalid length" }
        }
        return decoded
    }

    /** Encodes [value] with the URL-safe Base64 alphabet and without padding. */
    fun encode(value: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(value)
}
