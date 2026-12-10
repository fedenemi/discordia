package org.discordia.notifications

import com.icegreen.greenmail.util.GreenMail
import com.icegreen.greenmail.util.ServerSetup
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.application.ClaimedRecoveryEmail
import org.discordia.notifications.application.RecoveryEmailSender
import org.discordia.notifications.application.RecoveryEmailTransportException
import org.discordia.notifications.application.RecoveryEmailTransportFailureKind
import org.discordia.notifications.config.AmqpTopology
import org.discordia.notifications.config.RecoveryEmailProperties
import org.discordia.notifications.config.RecoveryEmailTopology
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.PasswordRecoveryRequestedEvent
import org.discordia.notifications.contract.PasswordRecoveryRequestedPayload
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope
import org.discordia.notifications.integration.AesGcmRecoveryEnvelopeOpener
import org.discordia.notifications.integration.SmtpRecoveryEmailSender
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.amqp.rabbit.core.RabbitAdmin
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.mail.javamail.JavaMailSender
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName
import tools.jackson.databind.ObjectMapper

@SpringBootTest
@Testcontainers(disabledWithoutDocker = true)
@Import(RecoveryEmailWorkflowIntegrationTests.RetryTestConfiguration::class)
class RecoveryEmailWorkflowIntegrationTests {
    @Autowired private lateinit var rabbitAdmin: RabbitAdmin
    @Autowired private lateinit var rabbitTemplate: RabbitTemplate
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var objectMapper: ObjectMapper
    @Autowired private lateinit var controlledSender: ControlledRecoveryEmailSender

    @BeforeEach
    fun resetState() {
        rabbitAdmin.purgeQueue(RecoveryEmailTopology.QUEUE, false)
        rabbitAdmin.purgeQueue(RecoveryEmailTopology.DEAD_LETTER_QUEUE, false)
        jdbc.update("DELETE FROM email_delivery_attempts")
        jdbc.update("DELETE FROM recovery_email_jobs")
        greenMail.purgeEmailFromAllMailboxes()
        controlledSender.failNext(0)
    }

    @Test
    fun consumesProtectedWorkAndDeliversOneRecordedRecoveryEmail() {
        publish(encryptedEvent(EXPIRES_AT))

        await("SMTP acceptance and terminal job") {
            greenMail.receivedMessages.size == 1 && jobStatus() == "sent"
        }

        val message = greenMail.receivedMessages.single()
        val body = message.content.toString()
        assertEquals("learner@example.com", message.allRecipients.single().toString())
        assertEquals(
            "<recovery.$EVENT_ID@notifications.discordia>",
            message.getHeader("Message-ID").single(),
        )
        assertContains(
            body,
            "http://localhost:5173/password-recovery#reset_id=$RESET_ID&token=$RESET_TOKEN",
        )
        assertEquals("sent", attemptStatus())
        assertEquals("smtp_accepted", attemptOutcome())
        assertNull(protectedPayload())
        assertNull(rabbitTemplate.receive(RecoveryEmailTopology.DEAD_LETTER_QUEUE))
    }

    @Test
    fun expiredWorkIsRecordedWithoutOpeningOrSendingItsProtectedPayload() {
        publish(encryptedEvent(Instant.parse("2020-01-01T00:00:00Z")))

        await("expired job") { jobStatus() == "expired" }

        assertTrue(greenMail.receivedMessages.isEmpty())
        assertEquals(0, attemptCount())
        assertNull(protectedPayload())
    }

    @Test
    fun authenticationFailureRecordsPermanentAttemptAndDeadLettersOriginalWork() {
        val event = encryptedEvent(EXPIRES_AT)
        val tampered =
            event.copy(
                payload =
                    event.payload.copy(
                        protectedEnvelope =
                            event.payload.protectedEnvelope.copy(
                                ciphertext =
                                    Base64Url.encode(
                                        Base64Url.decode(event.payload.protectedEnvelope.ciphertext)
                                            .also { it[0] = (it[0].toInt() xor 1).toByte() }
                                    )
                            )
                    )
            )
        val body = objectMapper.writeValueAsBytes(tampered)

        rabbitTemplate.convertAndSend(
            AmqpTopology.EVENTS_EXCHANGE,
            RecoveryEmailTopology.ROUTING_KEY,
            body,
        )

        await("permanent attempt and dead letter") {
            attemptStatus() == "permanent_failure" &&
                rabbitTemplate.receive(RecoveryEmailTopology.DEAD_LETTER_QUEUE) != null
        }
        assertEquals("failed", jobStatus())
        assertTrue(greenMail.receivedMessages.isEmpty())
        assertNull(protectedPayload())
    }

    @Test
    fun exactBrokerRedeliveryDoesNotCreateAnotherAttemptOrEmail() {
        val event = encryptedEvent(EXPIRES_AT)

        publish(event)
        publish(event)

        await("one terminal delivery") {
            greenMail.receivedMessages.size == 1 && jobStatus() == "sent"
        }
        Thread.sleep(250)

        assertEquals(1, greenMail.receivedMessages.size)
        assertEquals(1, attemptCount())
        assertNull(rabbitTemplate.receive(RecoveryEmailTopology.DEAD_LETTER_QUEUE))
    }

    @Test
    fun retriesKnownTransientSmtpFailureFromDurableWork() {
        controlledSender.failNext(1)

        publish(encryptedEvent(EXPIRES_AT))

        await("persisted retry and SMTP acceptance") {
            greenMail.receivedMessages.size == 1 && jobStatus() == "sent" && attemptCount() == 2
        }

        assertEquals(listOf("transient_failure", "sent"), attemptStatuses())
        assertNull(protectedPayload())
        assertNull(rabbitTemplate.receive(RecoveryEmailTopology.DEAD_LETTER_QUEUE))
    }

    private fun publish(event: PasswordRecoveryRequestedEvent) {
        rabbitTemplate.convertAndSend(
            AmqpTopology.EVENTS_EXCHANGE,
            RecoveryEmailTopology.ROUTING_KEY,
            objectMapper.writeValueAsBytes(event),
        )
    }

    private fun encryptedEvent(expiresAt: Instant): PasswordRecoveryRequestedEvent {
        val placeholder =
            ClaimedRecoveryEmail(
                sourceEventId = EVENT_ID,
                userId = USER_ID,
                resetId = RESET_ID,
                expiresAt = expiresAt,
                protectedEnvelope =
                    ProtectedRecoveryEnvelope(
                        version = 1,
                        keyId = KEY_ID,
                        nonce = Base64Url.encode(NONCE),
                        ciphertext = Base64Url.encode(ByteArray(16)),
                    ),
                attemptId = UUID.randomUUID(),
                attemptNumber = 1,
                leaseId = UUID.randomUUID(),
            )
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(KEY, "AES"), GCMParameterSpec(128, NONCE))
        cipher.updateAAD(AesGcmRecoveryEnvelopeOpener.authenticatedData(placeholder))
        val plaintext =
            """{"recipient_email":"learner@example.com","reset_token":"$RESET_TOKEN"}"""
                .toByteArray(StandardCharsets.UTF_8)
        val envelope =
            placeholder.protectedEnvelope.copy(
                ciphertext = Base64Url.encode(cipher.doFinal(plaintext))
            )
        return PasswordRecoveryRequestedEvent(
            id = EVENT_ID,
            type = EventTypes.PASSWORD_RECOVERY_REQUESTED,
            occurredAt = Instant.now(),
            payload = PasswordRecoveryRequestedPayload(USER_ID, RESET_ID, expiresAt, envelope),
        )
    }

    private fun jobStatus(): String? =
        jdbc.queryForObject(
            "SELECT max(status) FROM recovery_email_jobs WHERE source_event_id = ?",
            String::class.java,
            EVENT_ID,
        )

    private fun protectedPayload(): ByteArray? =
        jdbc.queryForObject(
            "SELECT protected_payload FROM recovery_email_jobs WHERE source_event_id = ?",
            ByteArray::class.java,
            EVENT_ID,
        )

    private fun attemptStatus(): String? =
        jdbc.queryForObject(
            "SELECT max(status) FROM email_delivery_attempts WHERE job_id = ?",
            String::class.java,
            EVENT_ID,
        )

    private fun attemptOutcome(): String? =
        jdbc.queryForObject(
            "SELECT max(outcome_code) FROM email_delivery_attempts WHERE job_id = ?",
            String::class.java,
            EVENT_ID,
        )

    private fun attemptCount(): Int =
        jdbc.queryForObject(
            "SELECT count(*) FROM email_delivery_attempts WHERE job_id = ?",
            Int::class.java,
            EVENT_ID,
        ) ?: -1

    private fun attemptStatuses(): List<String> =
        jdbc
            .queryForList(
                "SELECT status FROM email_delivery_attempts WHERE job_id = ? ORDER BY attempt_number",
                String::class.java,
                EVENT_ID,
            )
            .map(::requireNotNull)

    private fun await(description: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + TIMEOUT.toNanos()
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(25)
        }
        assertTrue(condition(), "Timed out waiting for $description")
    }

    companion object {
        private const val KEY_ID = "recovery-key-v1"
        private val KEY = ByteArray(32) { it.toByte() }
        private val NONCE = ByteArray(12) { (it + 1).toByte() }
        private val EVENT_ID = UUID.fromString("00000000-0000-0000-0000-000000000601")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000602")
        private val RESET_ID = UUID.fromString("00000000-0000-0000-0000-000000000603")
        private val EXPIRES_AT = Instant.parse("2099-09-15T13:00:00Z")
        private val RESET_TOKEN = Base64Url.encode(ByteArray(32) { 9 })
        private val TIMEOUT = Duration.ofSeconds(10)

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_recovery_workflow_test")

        @Container
        @JvmField
        val rabbitmq = RabbitMQContainer(DockerImageName.parse("rabbitmq:4.3.5-alpine"))

        @JvmField
        val greenMail =
            GreenMail(ServerSetup(0, "127.0.0.1", ServerSetup.PROTOCOL_SMTP)).also { it.start() }

        @JvmStatic
        @DynamicPropertySource
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("DATABASE_HOST", postgres::getHost)
            registry.add("DATABASE_PORT", postgres::getFirstMappedPort)
            registry.add("DATABASE_NAME", postgres::getDatabaseName)
            registry.add("DATABASE_USER", postgres::getUsername)
            registry.add("DATABASE_PASSWORD", postgres::getPassword)
            registry.add("spring.flyway.enabled") { true }
            registry.add("spring.flyway.user", postgres::getUsername)
            registry.add("spring.flyway.password", postgres::getPassword)
            registry.add("spring.flyway.placeholders.runtime_role", postgres::getUsername)
            registry.add("RABBITMQ_HOST", rabbitmq::getHost)
            registry.add("RABBITMQ_PORT", rabbitmq::getAmqpPort)
            registry.add("RABBITMQ_USER") { "guest" }
            registry.add("RABBITMQ_PASSWORD") { "guest" }
            registry.add("SMTP_HOST") { "127.0.0.1" }
            registry.add("SMTP_PORT") { greenMail.smtp.port }
            registry.add("RECOVERY_EMAIL_ENABLED") { true }
            registry.add("RECOVERY_EMAIL_FROM") { "no-reply@discordia.local" }
            registry.add("RECOVERY_EMAIL_LINK_BASE_URL") {
                "http://localhost:5173/password-recovery"
            }
            registry.add("RECOVERY_ENVELOPE_KEY_ID") { KEY_ID }
            registry.add("RECOVERY_ENVELOPE_KEY") { Base64Url.encode(KEY) }
            registry.add("RECOVERY_EMAIL_LEASE_SECONDS") { 30 }
        }

        @JvmStatic
        @AfterAll
        fun stopGreenMail() {
            greenMail.stop()
        }
    }

    @TestConfiguration(proxyBeanMethods = false)
    @Profile("!migration")
    class RetryTestConfiguration {
        @Bean
        @Primary
        fun controlledRecoveryEmailSender(
            mailSender: JavaMailSender,
            properties: RecoveryEmailProperties,
        ): ControlledRecoveryEmailSender =
            ControlledRecoveryEmailSender(
                SmtpRecoveryEmailSender(mailSender, properties.fromAddress)
            )
    }
}

/** Test SMTP boundary that can inject a known pre-send transient failure. */
class ControlledRecoveryEmailSender(private val delegate: RecoveryEmailSender) :
    RecoveryEmailSender {
    private val failuresRemaining = AtomicInteger()

    fun failNext(count: Int) {
        failuresRemaining.set(count)
    }

    override fun send(
        recipientEmail: String,
        recoveryLink: java.net.URI,
        expiresAt: Instant,
        messageId: String,
    ) {
        if (failuresRemaining.getAndUpdate { current -> maxOf(0, current - 1) } > 0) {
            throw RecoveryEmailTransportException(
                RecoveryEmailTransportFailureKind.TRANSIENT,
                "Injected pre-send SMTP failure",
                java.net.ConnectException("unavailable"),
            )
        }
        delegate.send(recipientEmail, recoveryLink, expiresAt, messageId)
    }
}
