package org.discordia.notifications.integration

import jakarta.mail.MessagingException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.URI
import java.net.UnknownHostException
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.util.Collections
import java.util.IdentityHashMap
import org.discordia.notifications.application.RecoveryEmailSender
import org.discordia.notifications.application.RecoveryEmailTransportException
import org.discordia.notifications.application.RecoveryEmailTransportFailureKind
import org.eclipse.angus.mail.smtp.SMTPAddressFailedException
import org.eclipse.angus.mail.smtp.SMTPSendFailedException
import org.eclipse.angus.mail.smtp.SMTPSenderFailedException
import org.springframework.mail.MailAuthenticationException
import org.springframework.mail.MailException
import org.springframework.mail.MailParseException
import org.springframework.mail.MailPreparationException
import org.springframework.mail.MailSendException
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
            throw RecoveryEmailTransportException(
                RecoveryEmailTransportFailureKind.PERMANENT,
                "SMTP message could not be constructed",
                failure,
            )
        } catch (failure: MailException) {
            throw RecoveryEmailTransportException(
                classifyMailFailure(failure),
                "SMTP did not confirm acceptance",
                failure,
            )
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

/** Classifies provider failures without parsing unstable or potentially sensitive messages. */
internal fun classifyMailFailure(failure: MailException): RecoveryEmailTransportFailureKind {
    val failures = failureGraph(failure)
    if (failures.any(::isPermanentEvidence)) {
        return RecoveryEmailTransportFailureKind.PERMANENT
    }
    val leaves = failures.filter { failureChildren(it).isEmpty() }
    if (leaves.isNotEmpty() && leaves.all(::isTransientEvidence)) {
        return RecoveryEmailTransportFailureKind.TRANSIENT
    }
    return RecoveryEmailTransportFailureKind.UNKNOWN
}

/** Permanent evidence takes precedence over every other observation in an aggregate failure. */
private fun isPermanentEvidence(failure: Throwable): Boolean =
    failure is MailAuthenticationException ||
        failure is MailParseException ||
        failure is MailPreparationException ||
        smtpResponseCode(failure)?.let { it in 500..599 } == true

/** Only leaves that prove pre-acceptance temporary failure are safe to retry. */
private fun isTransientEvidence(failure: Throwable): Boolean =
    failure is ConnectException ||
        failure is NoRouteToHostException ||
        failure is UnknownHostException ||
        smtpResponseCode(failure)?.let { it in 400..499 } == true

/** Traverses Spring causes, failed-message exceptions, and Jakarta Mail exception chains once. */
private fun failureGraph(root: Throwable): List<Throwable> {
    val seen = Collections.newSetFromMap(IdentityHashMap<Throwable, Boolean>())
    val pending = ArrayDeque<Throwable>().also { it += root }
    val failures = mutableListOf<Throwable>()
    while (pending.isNotEmpty()) {
        val failure = pending.removeFirst()
        if (!seen.add(failure)) continue
        failures += failure
        failureChildren(failure).forEach(pending::addLast)
    }
    return failures
}

/** Returns every structured child without inspecting exception-message text. */
private fun failureChildren(failure: Throwable): List<Throwable> = buildList {
    failure.cause?.let(::add)
    if (failure is MailSendException) addAll(failure.messageExceptions)
    if (failure is MessagingException) failure.nextException?.let(::add)
}

/** Returns a structured SMTP reply code when the provider supplied one. */
private fun smtpResponseCode(failure: Throwable): Int? =
    when (failure) {
        is SMTPAddressFailedException -> failure.returnCode
        is SMTPSenderFailedException -> failure.returnCode
        is SMTPSendFailedException -> failure.returnCode
        else -> null
    }
