package org.discordia.notifications.integration

import java.nio.charset.StandardCharsets
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.discordia.notifications.application.ClaimedRecoveryEmail
import org.discordia.notifications.application.InvalidRecoveryEnvelopeException
import org.discordia.notifications.application.RecoveryEmailContent
import org.discordia.notifications.application.RecoveryEnvelopeOpener
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.EventTypes
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

/** Opens version-one AES-256-GCM recovery envelopes with authenticated event metadata. */
class AesGcmRecoveryEnvelopeOpener(
    private val expectedKeyId: String,
    keyBytes: ByteArray,
    private val objectMapper: ObjectMapper,
) : RecoveryEnvelopeOpener {
    private val secretKey = SecretKeySpec(keyBytes.copyOf(), "AES")

    init {
        require(keyBytes.size == 32) { "Recovery envelope key must contain 32 bytes" }
    }

    /** Authenticates the ciphertext and decodes its bounded plaintext delivery contract. */
    override fun open(claim: ClaimedRecoveryEmail): RecoveryEmailContent =
        try {
            val envelope = claim.protectedEnvelope
            require(envelope.version == ENVELOPE_VERSION) {
                "Unsupported recovery envelope version"
            }
            require(envelope.keyId == expectedKeyId) { "Unknown recovery envelope key" }

            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                secretKey,
                GCMParameterSpec(GCM_TAG_BITS, Base64Url.decode(envelope.nonce, 12)),
            )
            cipher.updateAAD(authenticatedData(claim))
            val plaintext = cipher.doFinal(Base64Url.decode(envelope.ciphertext))
            val content = objectMapper.readValue(plaintext, RecoveryEnvelopePlaintext::class.java)
            RecoveryEmailContent(content.recipientEmail, content.resetToken)
        } catch (failure: Exception) {
            throw InvalidRecoveryEnvelopeException(
                "Protected recovery content could not be authenticated",
                failure,
            )
        }

    companion object {
        /** Current protected-envelope format identifier. */
        const val ENVELOPE_VERSION = 1

        /** Creates the exact UTF-8 associated-data contract shared with the Users producer. */
        fun authenticatedData(claim: ClaimedRecoveryEmail): ByteArray =
            listOf(
                    EventTypes.PASSWORD_RECOVERY_REQUESTED,
                    claim.sourceEventId.toString(),
                    claim.userId.toString(),
                    claim.resetId.toString(),
                    claim.expiresAt.epochSecond.toString(),
                    claim.expiresAt.nano.toString(),
                )
                .joinToString("\n")
                .toByteArray(StandardCharsets.UTF_8)

        private const val GCM_TAG_BITS = 128
    }
}

/** Decrypted version-one payload. It exists only for the duration of one delivery attempt. */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
private data class RecoveryEnvelopePlaintext(val recipientEmail: String, val resetToken: String)
