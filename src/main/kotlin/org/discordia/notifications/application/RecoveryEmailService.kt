package org.discordia.notifications.application

import java.net.URI
import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.PasswordRecoveryRequestedEvent
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope
import org.slf4j.LoggerFactory

/** Result of accepting and, when possible, delivering one recovery event. */
enum class RecoveryEmailOutcome {
    /** SMTP accepted the recovery message. */
    SENT,

    /** The recovery request expired before SMTP delivery began. */
    EXPIRED,

    /** A known-transient SMTP failure was durably scheduled for another attempt. */
    RETRY_SCHEDULED,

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

    /** The attempt limit was reached while recovering durable work. */
    data object Exhausted : RecoveryJobClaim

    /** The job is terminal, missing, or already claimed. */
    data object Unavailable : RecoveryJobClaim
}

/** Terminal result stored for one claimed attempt. */
enum class RecoveryAttemptCompletion {
    /** SMTP accepted the message. */
    SENT,

    /** SMTP definitively rejected or could not start delivery for a retryable reason. */
    TRANSIENT_FAILURE,

    /** Protected work was invalid and cannot succeed on retry. */
    PERMANENT_FAILURE,

    /** The request expired after claim but before SMTP was invoked. */
    EXPIRED,

    /** SMTP may have accepted the message, so the outcome cannot be asserted. */
    UNKNOWN,
}

/** Durable job transition paired atomically with one attempt completion. */
enum class RecoveryJobDisposition {
    /** SMTP accepted the message. */
    SENT,

    /** No further delivery attempt is permitted. */
    FAILED,

    /** The reset request can no longer be usefully delivered. */
    EXPIRED,

    /** Protected material remains available until the next due attempt. */
    RETRY,
}

/** Complete description of one attempt result and the resulting job state. */
data class RecoveryCompletion(
    val attempt: RecoveryAttemptCompletion,
    val job: RecoveryJobDisposition,
    val outcomeCode: String,
    val retryDelay: Duration? = null,
) {
    init {
        require(outcomeCode.length in 1..64) { "Recovery outcome code length is invalid" }
        require((job == RecoveryJobDisposition.RETRY) == (retryDelay != null)) {
            "Only retry transitions have a retry delay"
        }
        require(
            job != RecoveryJobDisposition.RETRY ||
                attempt == RecoveryAttemptCompletion.TRANSIENT_FAILURE
        ) {
            "Only a known-transient attempt may be scheduled for retry"
        }
        require(retryDelay == null || (!retryDelay.isNegative && !retryDelay.isZero)) {
            "Recovery retry delay must be positive"
        }
    }
}

/** Persistence operations that surround, but never include, external SMTP I/O. */
interface RecoveryEmailStore {
    /** Inserts a new job or classifies an equivalent/conflicting duplicate. */
    fun accept(event: PasswordRecoveryRequestedEvent): RecoveryJobAcceptance

    /** Claims one pending job and creates its started delivery-attempt record atomically. */
    fun claim(sourceEventId: UUID, leaseId: UUID, leaseDuration: Duration): RecoveryJobClaim

    /** Claims one due pending job or reclaims one expired worker lease without waiting on peers. */
    fun claimNext(leaseId: UUID, leaseDuration: Duration): RecoveryJobClaim

    /** Checks expiry using the database clock while [claim]'s lease remains authoritative. */
    fun isExpired(claim: ClaimedRecoveryEmail): Boolean

    /** Completes the attempt and returns the database-resolved job disposition. */
    fun complete(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryCompletion,
    ): RecoveryJobDisposition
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
class RecoveryEmailTransportException(
    val kind: RecoveryEmailTransportFailureKind,
    message: String,
    cause: Throwable,
) : RuntimeException(message, cause)

/** Classification of a failed SMTP operation at the external adapter boundary. */
enum class RecoveryEmailTransportFailureKind {
    /** SMTP did not accept the message and a later attempt may succeed. */
    TRANSIENT,

    /** The same message cannot succeed without changing its input or configuration. */
    PERMANENT,

    /** Delivery may have begun, so acceptance cannot be proved or disproved. */
    UNKNOWN,
}

/** Indicates work that must be dead-lettered rather than durably retried. */
class PermanentRecoveryEmailException(message: String, cause: Throwable) :
    RuntimeException(message, cause)

/** Application boundary for recovery-email events. */
fun interface RecoveryEmailHandler {
    /** Persists, claims, and attempts delivery of one recovery event. */
    fun handle(event: PasswordRecoveryRequestedEvent): RecoveryEmailOutcome
}

/** Application boundary used by the scheduled durable-retry worker. */
fun interface RecoveryEmailRetryHandler {
    /** Processes at most one due or abandoned job and reports whether work was found. */
    fun retryNext(): Boolean
}

/** Bounded persisted backoff policy for known-transient SMTP failures. */
class RecoveryEmailRetryPolicy {
    /** Returns the persisted delay for another attempt, or exhaustion at the schema limit. */
    fun decide(attemptNumber: Short): RecoveryRetryDecision {
        if (attemptNumber.toInt() >= MAX_ATTEMPTS) return RecoveryRetryDecision.Exhausted
        return RecoveryRetryDecision.RetryAfter(RETRY_DELAYS[attemptNumber.toInt() - 1])
    }

    companion object {
        /** Matches the applied schema limit for one recovery-email job. */
        const val MAX_ATTEMPTS: Int = 5

        private val RETRY_DELAYS =
            listOf(
                Duration.ofSeconds(1),
                Duration.ofSeconds(2),
                Duration.ofSeconds(4),
                Duration.ofSeconds(8),
            )
    }
}

/** Result of applying the bounded retry policy after a transient attempt. */
sealed interface RecoveryRetryDecision {
    /** Another attempt may begin after [delay], measured by PostgreSQL at completion. */
    data class RetryAfter(val delay: Duration) : RecoveryRetryDecision

    /** The schema-backed attempt limit has been reached. */
    data object Exhausted : RecoveryRetryDecision
}

/** Coordinates durable work around one bounded SMTP side effect. */
class RecoveryEmailService(
    private val store: RecoveryEmailStore,
    private val envelopeOpener: RecoveryEnvelopeOpener,
    private val sender: RecoveryEmailSender,
    private val recoveryLinkBase: URI,
    private val leaseDuration: Duration,
    private val retryPolicy: RecoveryEmailRetryPolicy = RecoveryEmailRetryPolicy(),
) : RecoveryEmailHandler, RecoveryEmailRetryHandler {

    /** Delivers one event while keeping every database transaction outside SMTP I/O. */
    override fun handle(event: PasswordRecoveryRequestedEvent): RecoveryEmailOutcome {
        val acceptance =
            try {
                store.accept(event)
            } catch (conflict: RecoveryJobConflictException) {
                throw PermanentRecoveryEmailException("Conflicting recovery event", conflict)
            }
        if (acceptance == RecoveryJobAcceptance.EXPIRED) return RecoveryEmailOutcome.EXPIRED

        return when (val claim = claim(event.id)) {
            RecoveryJobClaim.Expired -> RecoveryEmailOutcome.EXPIRED
            RecoveryJobClaim.Exhausted -> RecoveryEmailOutcome.ALREADY_PROCESSED
            RecoveryJobClaim.Unavailable -> RecoveryEmailOutcome.ALREADY_PROCESSED
            is RecoveryJobClaim.Claimed -> deliver(claim.email)
        }
    }

    /** Processes one database-owned retry independently of the original broker delivery. */
    override fun retryNext(): Boolean {
        val claim = store.claimNext(leaseId = UUID.randomUUID(), leaseDuration = leaseDuration)
        return when (claim) {
            RecoveryJobClaim.Unavailable -> false
            RecoveryJobClaim.Expired,
            RecoveryJobClaim.Exhausted -> true
            is RecoveryJobClaim.Claimed -> {
                deliver(claim.email)
                true
            }
        }
    }

    /** Allocates a short ownership lease before any protected data is opened. */
    private fun claim(sourceEventId: UUID): RecoveryJobClaim {
        return store.claim(
            sourceEventId = sourceEventId,
            leaseId = UUID.randomUUID(),
            leaseDuration = leaseDuration,
        )
    }

    /** Opens and sends one claimed job, then records the observable outcome. */
    private fun deliver(claim: ClaimedRecoveryEmail): RecoveryEmailOutcome {
        val content = openOrFail(claim)
        if (store.isExpired(claim)) {
            store.complete(
                claim,
                RecoveryCompletion(
                    RecoveryAttemptCompletion.EXPIRED,
                    RecoveryJobDisposition.EXPIRED,
                    "expired_before_smtp",
                ),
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
            return handleTransportFailure(claim, failure)
        }
        store.complete(
            claim,
            RecoveryCompletion(
                RecoveryAttemptCompletion.SENT,
                RecoveryJobDisposition.SENT,
                "smtp_accepted",
            ),
        )
        logger.info(
            "Recovery email accepted by SMTP: event_id={} attempt={}",
            claim.sourceEventId,
            claim.attemptNumber,
        )
        return RecoveryEmailOutcome.SENT
    }

    /** Applies retry policy only to an SMTP failure known not to have been accepted. */
    private fun handleTransportFailure(
        claim: ClaimedRecoveryEmail,
        failure: RecoveryEmailTransportException,
    ): RecoveryEmailOutcome =
        when (failure.kind) {
            RecoveryEmailTransportFailureKind.TRANSIENT -> completeTransientFailure(claim, failure)
            RecoveryEmailTransportFailureKind.PERMANENT ->
                completeTerminalFailure(
                    claim,
                    RecoveryAttemptCompletion.PERMANENT_FAILURE,
                    "smtp_permanent_failure",
                    failure,
                )
            RecoveryEmailTransportFailureKind.UNKNOWN ->
                completeTerminalFailure(
                    claim,
                    RecoveryAttemptCompletion.UNKNOWN,
                    "smtp_result_unknown",
                    failure,
                )
        }

    /** Persists a retry time or terminalizes when expiry or the attempt limit wins. */
    private fun completeTransientFailure(
        claim: ClaimedRecoveryEmail,
        failure: RecoveryEmailTransportException,
    ): RecoveryEmailOutcome {
        return when (val decision = retryPolicy.decide(claim.attemptNumber)) {
            is RecoveryRetryDecision.RetryAfter -> {
                val disposition =
                    store.complete(
                        claim,
                        RecoveryCompletion(
                            RecoveryAttemptCompletion.TRANSIENT_FAILURE,
                            RecoveryJobDisposition.RETRY,
                            "smtp_transient_failure",
                            decision.delay,
                        ),
                    )
                logger.warn(
                    "Recovery email attempt failed: event_id={} attempt={} next={}",
                    claim.sourceEventId,
                    claim.attemptNumber,
                    disposition,
                )
                when (disposition) {
                    RecoveryJobDisposition.RETRY -> RecoveryEmailOutcome.RETRY_SCHEDULED
                    RecoveryJobDisposition.EXPIRED -> RecoveryEmailOutcome.EXPIRED
                    else -> error("Transient retry resolved to an invalid job disposition")
                }
            }
            RecoveryRetryDecision.Exhausted ->
                completeTerminalFailure(
                    claim,
                    RecoveryAttemptCompletion.TRANSIENT_FAILURE,
                    "smtp_attempts_exhausted",
                    failure,
                )
        }
    }

    /** Converts invalid protected work into a recorded permanent failure. */
    private fun openOrFail(claim: ClaimedRecoveryEmail): RecoveryEmailContent =
        try {
            envelopeOpener.open(claim)
        } catch (failure: InvalidRecoveryEnvelopeException) {
            completeTerminalFailure(
                claim,
                RecoveryAttemptCompletion.PERMANENT_FAILURE,
                "invalid_recovery_envelope",
                failure,
            )
        }

    /** Records a terminal failure before the current caller handles the terminal outcome. */
    private fun completeTerminalFailure(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryAttemptCompletion,
        outcomeCode: String,
        failure: RuntimeException,
    ): Nothing {
        try {
            store.complete(
                claim,
                RecoveryCompletion(completion, RecoveryJobDisposition.FAILED, outcomeCode),
            )
        } catch (recordingFailure: RuntimeException) {
            recordingFailure.addSuppressed(failure)
            throw recordingFailure
        }
        logger.error(
            "Recovery email will not be delivered: event_id={} attempt={} outcome={}",
            claim.sourceEventId,
            claim.attemptNumber,
            outcomeCode,
        )
        throw PermanentRecoveryEmailException("Recovery email delivery failed", failure)
    }

    /** Builds a client-side fragment so the bearer token is absent from ordinary HTTP logs. */
    private fun recoveryLink(claim: ClaimedRecoveryEmail, resetToken: String): URI =
        URI.create("$recoveryLinkBase#reset_id=${claim.resetId}&token=$resetToken")

    private companion object {
        private val logger = LoggerFactory.getLogger(RecoveryEmailService::class.java)
    }
}
