package org.discordia.notifications.application

import java.net.URI
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.PasswordRecoveryRequestedEvent
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope

/** Result of accepting and, when possible, delivering one recovery event. */
enum class RecoveryEmailOutcome {
    /** SMTP accepted the recovery message. */
    SENT,

    /** The recovery request expired before SMTP delivery began. */
    EXPIRED,

    /** The durable job was already terminal or is currently owned by another delivery. */
    ALREADY_PROCESSED,
}

/** Result of inserting an event into durable recovery work. */
enum class RecoveryJobAcceptance {
    /** A new deliverable job was inserted. */
    ACCEPTED,

    /** A byte-for-byte equivalent event was already stored. */
    DUPLICATE,

    /** A newly observed event was already expired and was stored without protected material. */
    EXPIRED,
}

/** Durable recovery data returned only after one worker has claimed the job. */
data class ClaimedRecoveryEmail(
    val sourceEventId: UUID,
    val userId: UUID,
    val resetId: UUID,
    val expiresAt: Instant,
    val protectedEnvelope: ProtectedRecoveryEnvelope,
    val attemptId: UUID,
    val attemptNumber: Short,
    val leaseId: UUID,
)

/** Result of trying to claim a durable recovery job. */
sealed interface RecoveryJobClaim {
    /** The caller owns one delivery attempt. */
    data class Claimed(val email: ClaimedRecoveryEmail) : RecoveryJobClaim

    /** The job became expired while it was waiting to be claimed. */
    data object Expired : RecoveryJobClaim

    /** The job is terminal, missing, or already claimed. */
    data object Unavailable : RecoveryJobClaim
}

/** Terminal result stored for one claimed attempt. */
enum class RecoveryAttemptCompletion {
    /** SMTP accepted the message. */
    SENT,

    /** Protected work was invalid and cannot succeed on retry. */
    PERMANENT_FAILURE,

    /** The request expired after claim but before SMTP was invoked. */
    EXPIRED,

    /** SMTP may have accepted the message, so the outcome cannot be asserted. */
    UNKNOWN,
}

/** Persistence operations that surround, but never include, external SMTP I/O. */
interface RecoveryEmailStore {
    /** Inserts a new job or classifies an equivalent/conflicting duplicate. */
    fun accept(event: PasswordRecoveryRequestedEvent, receivedAt: Instant): RecoveryJobAcceptance

    /** Claims one pending job and creates its started delivery-attempt record atomically. */
    fun claim(
        sourceEventId: UUID,
        claimedAt: Instant,
        leaseId: UUID,
        leaseExpiresAt: Instant,
    ): RecoveryJobClaim

    /** Completes the attempt and its job only while [claim]'s lease is still authoritative. */
    fun complete(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryAttemptCompletion,
        outcomeCode: String,
        completedAt: Instant,
    )
}

/** Plaintext opened from a protected recovery envelope and retained only in memory. */
data class RecoveryEmailContent(val recipientEmail: String, val resetToken: String) {
    init {
        require(recipientEmail.length in 1..254) { "Recipient email length is invalid" }
        require(recipientEmail == recipientEmail.trim().lowercase()) {
            "Recipient email must be normalized"
        }
        require('@' in recipientEmail && recipientEmail.none(Char::isISOControl)) {
            "Recipient email is invalid"
        }
        Base64Url.decode(resetToken, expectedLength = 32)
    }
}

/** Opens authenticated recovery content without persisting or logging plaintext. */
fun interface RecoveryEnvelopeOpener {
    /** Authenticates [claim]'s metadata and returns its in-memory delivery content. */
    fun open(claim: ClaimedRecoveryEmail): RecoveryEmailContent
}

/** External SMTP boundary for one already-validated recovery message. */
fun interface RecoveryEmailSender {
    /** Sends a plain-text recovery email; success means SMTP acceptance, not inbox delivery. */
    fun send(recipientEmail: String, recoveryLink: URI, expiresAt: Instant, messageId: String)
}

/** Indicates conflicting event/reset identities in durable recovery work. */
class RecoveryJobConflictException(message: String) : RuntimeException(message)

/** Indicates protected recovery content that cannot be authenticated or decoded. */
class InvalidRecoveryEnvelopeException(message: String, cause: Throwable? = null) :
    RuntimeException(message, cause)

/** Indicates an SMTP result that cannot be treated as a confirmed delivery. */
class RecoveryEmailTransportException(message: String, cause: Throwable) :
    RuntimeException(message, cause)

/** Indicates work that must be dead-lettered without retry in the DIS-115 one-shot slice. */
class PermanentRecoveryEmailException(message: String, cause: Throwable) :
    RuntimeException(message, cause)

/** Application boundary for recovery-email events. */
fun interface RecoveryEmailHandler {
    /** Persists, claims, and attempts delivery of one recovery event. */
    fun handle(event: PasswordRecoveryRequestedEvent): RecoveryEmailOutcome
}

/** Coordinates durable work around one bounded SMTP side effect. */
class RecoveryEmailService(
    private val store: RecoveryEmailStore,
    private val envelopeOpener: RecoveryEnvelopeOpener,
    private val sender: RecoveryEmailSender,
    private val recoveryLinkBase: URI,
    private val leaseDuration: Duration,
    private val clock: Clock = Clock.systemUTC(),
) : RecoveryEmailHandler {

    /** Delivers one event while keeping every database transaction outside SMTP I/O. */
    override fun handle(event: PasswordRecoveryRequestedEvent): RecoveryEmailOutcome {
        val acceptance =
            try {
                store.accept(event, clock.instant())
            } catch (conflict: RecoveryJobConflictException) {
                throw PermanentRecoveryEmailException("Conflicting recovery event", conflict)
            }
        if (acceptance == RecoveryJobAcceptance.EXPIRED) return RecoveryEmailOutcome.EXPIRED

        return when (val claim = claim(event.id)) {
            RecoveryJobClaim.Expired -> RecoveryEmailOutcome.EXPIRED
            RecoveryJobClaim.Unavailable -> RecoveryEmailOutcome.ALREADY_PROCESSED
            is RecoveryJobClaim.Claimed -> deliver(claim.email)
        }
    }

    /** Allocates a short ownership lease before any protected data is opened. */
    private fun claim(sourceEventId: UUID): RecoveryJobClaim {
        val claimedAt = clock.instant()
        return store.claim(
            sourceEventId = sourceEventId,
            claimedAt = claimedAt,
            leaseId = UUID.randomUUID(),
            leaseExpiresAt = claimedAt.plus(leaseDuration),
        )
    }

    /** Opens and sends one claimed job, then records the observable outcome. */
    private fun deliver(claim: ClaimedRecoveryEmail): RecoveryEmailOutcome {
        val content = openOrFail(claim)
        if (!claim.expiresAt.isAfter(clock.instant())) {
            store.complete(
                claim,
                RecoveryAttemptCompletion.EXPIRED,
                "expired_before_smtp",
                clock.instant(),
            )
            return RecoveryEmailOutcome.EXPIRED
        }
        try {
            sender.send(
                recipientEmail = content.recipientEmail,
                recoveryLink = recoveryLink(claim, content.resetToken),
                expiresAt = claim.expiresAt,
                messageId = "<recovery.${claim.sourceEventId}@notifications.discordia>",
            )
        } catch (failure: RecoveryEmailTransportException) {
            completeFailure(
                claim,
                RecoveryAttemptCompletion.UNKNOWN,
                "smtp_result_unknown",
                failure,
            )
        }
        store.complete(claim, RecoveryAttemptCompletion.SENT, "smtp_accepted", clock.instant())
        return RecoveryEmailOutcome.SENT
    }

    /** Converts invalid protected work into a recorded permanent failure. */
    private fun openOrFail(claim: ClaimedRecoveryEmail): RecoveryEmailContent =
        try {
            envelopeOpener.open(claim)
        } catch (failure: InvalidRecoveryEnvelopeException) {
            completeFailure(
                claim,
                RecoveryAttemptCompletion.PERMANENT_FAILURE,
                "invalid_recovery_envelope",
                failure,
            )
        }

    /** Records a terminal failure before surfacing it to the listener for dead-lettering. */
    private fun completeFailure(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryAttemptCompletion,
        outcomeCode: String,
        failure: RuntimeException,
    ): Nothing {
        try {
            store.complete(claim, completion, outcomeCode, clock.instant())
        } catch (recordingFailure: RuntimeException) {
            recordingFailure.addSuppressed(failure)
            throw recordingFailure
        }
        throw PermanentRecoveryEmailException("Recovery email delivery failed", failure)
    }

    /** Builds a client-side fragment so the bearer token is absent from ordinary HTTP logs. */
    private fun recoveryLink(claim: ClaimedRecoveryEmail, resetToken: String): URI =
        URI.create("$recoveryLinkBase#reset_id=${claim.resetId}&token=$resetToken")
}
