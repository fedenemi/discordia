package org.discordia.notifications.contract

import java.util.Base64
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class ProtectedRecoveryEnvelope(
    val version: Int,
    val keyId: String,
    val nonce: String,
    val ciphertext: String,
) {
    init {
        require(version > 0) { "Envelope version must be positive" }
        require(keyId.isNotBlank()) { "Envelope key ID must not be blank" }
        Base64Url.decode(nonce, expectedLength = 12)
        require(Base64Url.decode(ciphertext).size >= GCM_TAG_LENGTH) {
            "Envelope ciphertext must include an authentication tag"
        }
    }

    companion object {
        private const val GCM_TAG_LENGTH = 16
    }
}

object Base64Url {
    private val allowed = Regex("^[A-Za-z0-9_-]*$")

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

    fun encode(value: ByteArray): String =
        Base64.getUrlEncoder().withoutPadding().encodeToString(value)
}
