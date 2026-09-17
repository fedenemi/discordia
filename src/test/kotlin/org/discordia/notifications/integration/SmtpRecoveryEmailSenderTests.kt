package org.discordia.notifications.integration

import com.icegreen.greenmail.util.GreenMail
import com.icegreen.greenmail.util.ServerSetup
import jakarta.mail.internet.InternetAddress
import java.net.ConnectException
import java.net.URI
import java.time.Instant
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import org.discordia.notifications.application.RecoveryEmailTransportException
import org.discordia.notifications.application.RecoveryEmailTransportFailureKind
import org.eclipse.angus.mail.smtp.SMTPAddressFailedException
import org.junit.jupiter.api.Test
import org.springframework.mail.MailAuthenticationException
import org.springframework.mail.MailSendException
import org.springframework.mail.javamail.JavaMailSenderImpl

class SmtpRecoveryEmailSenderTests {

    @Test
    fun sendsPlainTextRecoveryMessageWithStableIdentity() {
        val greenMail =
            GreenMail(ServerSetup(0, "127.0.0.1", ServerSetup.PROTOCOL_SMTP)).also { it.start() }
        try {
            val mailSender =
                JavaMailSenderImpl().also {
                    it.host = "127.0.0.1"
                    it.port = greenMail.smtp.port
                }
            val sender = SmtpRecoveryEmailSender(mailSender, "no-reply@discordia.local")

            sender.send(RECIPIENT, RECOVERY_LINK, EXPIRES_AT, MESSAGE_ID)

            check(greenMail.waitForIncomingEmail(2_000, 1))
            val message = greenMail.receivedMessages.single()
            assertEquals("Reset your Discordia password", message.subject)
            assertEquals(RECIPIENT, message.allRecipients.single().toString())
            assertEquals("no-reply@discordia.local", message.from.single().toString())
            assertEquals(MESSAGE_ID, message.getHeader("Message-ID").single())
            assertContains(message.content.toString(), RECOVERY_LINK.toString())
            assertContains(message.content.toString(), EXPIRES_AT.toString())
        } finally {
            greenMail.stop()
        }
    }

    @Test
    fun translatesSmtpConnectionFailureWithoutProviderDetails() {
        val mailSender =
            JavaMailSenderImpl().also {
                it.host = "127.0.0.1"
                it.port = 1
                it.javaMailProperties["mail.smtp.connectiontimeout"] = "100"
            }
        val sender = SmtpRecoveryEmailSender(mailSender, "no-reply@discordia.local")

        val thrown =
            assertFailsWith<RecoveryEmailTransportException> {
                sender.send(RECIPIENT, RECOVERY_LINK, EXPIRES_AT, MESSAGE_ID)
            }

        assertEquals("SMTP did not confirm acceptance", thrown.message)
        assertEquals(RecoveryEmailTransportFailureKind.TRANSIENT, thrown.kind)
    }

    @Test
    fun classifiesStructuredSmtpResponseCodesWithoutParsingProviderText() {
        val transient =
            MailSendException(
                mapOf(
                    Any() to
                        SMTPAddressFailedException(
                            InternetAddress(RECIPIENT),
                            "RCPT TO",
                            451,
                            "temporary",
                        )
                )
            )
        val permanent =
            MailSendException(
                mapOf(
                    Any() to
                        SMTPAddressFailedException(
                            InternetAddress(RECIPIENT),
                            "RCPT TO",
                            550,
                            "rejected",
                        )
                )
            )

        assertEquals(RecoveryEmailTransportFailureKind.TRANSIENT, classifyMailFailure(transient))
        assertEquals(RecoveryEmailTransportFailureKind.PERMANENT, classifyMailFailure(permanent))
    }

    @Test
    fun treatsAuthenticationAsPermanentAndUnstructuredSendFailureAsUnknown() {
        assertEquals(
            RecoveryEmailTransportFailureKind.PERMANENT,
            classifyMailFailure(MailAuthenticationException("authentication failed")),
        )
        assertEquals(
            RecoveryEmailTransportFailureKind.UNKNOWN,
            classifyMailFailure(MailSendException("unconfirmed")),
        )
    }

    @Test
    fun permanentAndUnknownEvidencePreventMixedFailuresFromBeingRetried() {
        val permanentWithConnection =
            MailSendException(
                mapOf(
                    Any() to ConnectException("unavailable"),
                    Any() to
                        SMTPAddressFailedException(
                            InternetAddress(RECIPIENT),
                            "RCPT TO",
                            550,
                            "rejected",
                        ),
                )
            )
        val transientWithUnknown =
            MailSendException(
                mapOf(
                    Any() to ConnectException("unavailable"),
                    Any() to IllegalStateException("unconfirmed"),
                )
            )

        assertEquals(
            RecoveryEmailTransportFailureKind.PERMANENT,
            classifyMailFailure(permanentWithConnection),
        )
        assertEquals(
            RecoveryEmailTransportFailureKind.UNKNOWN,
            classifyMailFailure(transientWithUnknown),
        )
    }

    companion object {
        private const val RECIPIENT = "learner@example.com"
        private const val MESSAGE_ID =
            "<recovery.00000000-0000-0000-0000-000000000301@notifications.discordia>"
        private val EXPIRES_AT = Instant.parse("2026-09-15T13:00:00Z")
        private val RECOVERY_LINK =
            URI.create(
                "http://localhost:5173/password-recovery#reset_id=" +
                    "00000000-0000-0000-0000-000000000302&token=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
            )
    }
}
