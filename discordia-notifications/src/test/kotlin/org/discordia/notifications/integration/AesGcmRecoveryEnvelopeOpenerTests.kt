package org.discordia.notifications.integration

import java.nio.charset.StandardCharsets
import java.time.Instant
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import org.discordia.notifications.application.ClaimedRecoveryEmail
import org.discordia.notifications.application.InvalidRecoveryEnvelopeException
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.annotation.Import
import tools.jackson.databind.ObjectMapper

@SpringBootTest(
    properties =
        [
            "DATABASE_HOST=localhost",
            "DATABASE_PORT=5432",
            "DATABASE_NAME=discordia_notifications_test",
            "DATABASE_USER=notifications_app",
            "DATABASE_PASSWORD=runtime-password",
            "RABBITMQ_HOST=localhost",
            "RABBITMQ_PORT=5672",
            "RABBITMQ_USER=notifications",
            "RABBITMQ_PASSWORD=rabbit-password",
            "SMTP_HOST=localhost",
            "SMTP_PORT=3025",
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
            "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
        ]
)
@Import(DisabledRabbitListenersTestConfiguration::class)
class AesGcmRecoveryEnvelopeOpenerTests {

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Test
    fun opensContentOnlyWhenCiphertextAndMetadataAuthenticate() {
        val claim = encryptedClaim(VALID_PLAINTEXT)
        val opener = AesGcmRecoveryEnvelopeOpener(KEY_ID, KEY, objectMapper)

        val content = opener.open(claim)

        assertEquals("learner@example.com", content.recipientEmail)
        assertEquals(RESET_TOKEN, content.resetToken)
    }

    @Test
    fun rejectsTamperedAuthenticatedMetadata() {
        val claim = encryptedClaim(VALID_PLAINTEXT)
        val tampered = claim.copy(resetId = UUID.fromString("00000000-0000-0000-0000-000000000999"))
        val opener = AesGcmRecoveryEnvelopeOpener(KEY_ID, KEY, objectMapper)

        assertFailsWith<InvalidRecoveryEnvelopeException> { opener.open(tampered) }
    }

    @Test
    fun rejectsWrongKeyIdentifiersAndCiphertext() {
        val claim = encryptedClaim(VALID_PLAINTEXT)
        val opener = AesGcmRecoveryEnvelopeOpener(KEY_ID, KEY, objectMapper)

        assertFailsWith<InvalidRecoveryEnvelopeException> {
            opener.open(
                claim.copy(
                    protectedEnvelope = claim.protectedEnvelope.copy(keyId = "different-key")
                )
            )
        }
        assertFailsWith<InvalidRecoveryEnvelopeException> {
            opener.open(
                claim.copy(
                    protectedEnvelope =
                        claim.protectedEnvelope.copy(
                            ciphertext =
                                Base64Url.encode(
                                    Base64Url.decode(claim.protectedEnvelope.ciphertext).also {
                                        it[0] = (it[0].toInt() xor 1).toByte()
                                    }
                                )
                        )
                )
            )
        }
    }

    @Test
    fun rejectsMalformedDecryptedDeliveryContent() {
        val opener = AesGcmRecoveryEnvelopeOpener(KEY_ID, KEY, objectMapper)

        assertFailsWith<InvalidRecoveryEnvelopeException> {
            opener.open(
                encryptedClaim(
                    """{"recipient_email":"Learner@example.com","reset_token":"short"}"""
                )
            )
        }
    }

    private fun encryptedClaim(plaintext: String): ClaimedRecoveryEmail {
        val placeholder =
            ClaimedRecoveryEmail(
                sourceEventId = EVENT_ID,
                userId = USER_ID,
                resetId = RESET_ID,
                expiresAt = EXPIRES_AT,
                protectedEnvelope =
                    ProtectedRecoveryEnvelope(
                        1,
                        KEY_ID,
                        Base64Url.encode(NONCE),
                        Base64Url.encode(ByteArray(16)),
                    ),
                attemptId = ATTEMPT_ID,
                attemptNumber = 1,
                leaseId = LEASE_ID,
            )
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(KEY, "AES"), GCMParameterSpec(128, NONCE))
        cipher.updateAAD(AesGcmRecoveryEnvelopeOpener.authenticatedData(placeholder))
        val ciphertext = cipher.doFinal(plaintext.toByteArray(StandardCharsets.UTF_8))
        return placeholder.copy(
            protectedEnvelope =
                placeholder.protectedEnvelope.copy(ciphertext = Base64Url.encode(ciphertext))
        )
    }

    companion object {
        private const val KEY_ID = "recovery-key-v1"
        private val KEY = ByteArray(32) { it.toByte() }
        private val NONCE = ByteArray(12) { (it + 1).toByte() }
        private val EVENT_ID = UUID.fromString("00000000-0000-0000-0000-000000000201")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000202")
        private val RESET_ID = UUID.fromString("00000000-0000-0000-0000-000000000203")
        private val ATTEMPT_ID = UUID.fromString("00000000-0000-0000-0000-000000000204")
        private val LEASE_ID = UUID.fromString("00000000-0000-0000-0000-000000000205")
        private val EXPIRES_AT = Instant.parse("2026-09-15T13:00:00Z")
        private val RESET_TOKEN = Base64Url.encode(ByteArray(32) { 9 })
        private val VALID_PLAINTEXT =
            """{"recipient_email":"learner@example.com","reset_token":"$RESET_TOKEN"}"""
    }
}
