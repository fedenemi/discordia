package org.discordia.notifications.integration

import jakarta.mail.MessagingException
import java.net.URI
import java.nio.charset.StandardCharsets
import java.time.Instant
import org.discordia.notifications.application.RecoveryEmailSender
import org.discordia.notifications.application.RecoveryEmailTransportException
import org.springframework.mail.MailException
import org.springframework.mail.javamail.JavaMailSender
import org.springframework.mail.javamail.MimeMessageHelper

/** Sends plain-text password-recovery messages through the configured SMTP service. */
class SmtpRecoveryEmailSender(
    private val mailSender: JavaMailSender,
    private val fromAddress: String,
) : RecoveryEmailSender {

    /**
     * Returns only after SMTP accepts the message, translating provider details to a safe failure.
     */
    override fun send(
        recipientEmail: String,
        recoveryLink: URI,
        expiresAt: Instant,
        messageId: String,
    ) {
        try {
            val message = mailSender.createMimeMessage()
            MimeMessageHelper(message, false, StandardCharsets.UTF_8.name()).also { helper ->
                helper.setFrom(fromAddress)
                helper.setTo(recipientEmail)
                helper.setSubject("Reset your Discordia password")
                helper.setText(body(recoveryLink, expiresAt), false)
            }
            message.setHeader("Message-ID", messageId)
            mailSender.send(message)
        } catch (failure: MessagingException) {
            throw RecoveryEmailTransportException("SMTP message could not be constructed", failure)
        } catch (failure: MailException) {
            throw RecoveryEmailTransportException("SMTP did not confirm acceptance", failure)
        }
    }

    /** Keeps the first delivery template deliberately small and free of executable HTML. */
    private fun body(recoveryLink: URI, expiresAt: Instant): String =
        """
        A password reset was requested for your Discordia account.

        Open this link before $expiresAt:
        $recoveryLink

        If you did not request this reset, you can ignore this email.
        """
            .trimIndent()
}
