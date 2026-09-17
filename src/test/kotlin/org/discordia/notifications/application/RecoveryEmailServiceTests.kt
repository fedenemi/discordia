package org.discordia.notifications.application

import java.net.URI
import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.PasswordRecoveryRequestedEvent
import org.discordia.notifications.contract.PasswordRecoveryRequestedPayload
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope
import org.junit.jupiter.api.Test

class RecoveryEmailServiceTests {

    @Test
    fun persistsClaimsSendsAndRecordsSmtpAcceptance() {
        val store = RecordingStore(claim = RecoveryJobClaim.Claimed(CLAIM))
        val deliveries = mutableListOf<Delivery>()
        val service = service(store = store, deliveries = deliveries)

        val outcome = service.handle(EVENT)

        assertEquals(RecoveryEmailOutcome.SENT, outcome)
        assertEquals(1, store.accepted.size)
        assertEquals(listOf(EVENT.id), store.claimed)
        assertEquals(
            listOf(Completion(RecoveryAttemptCompletion.SENT, "smtp_accepted")),
            store.completions,
        )
        val delivery = deliveries.single()
        assertEquals("learner@example.com", delivery.recipient)
        assertEquals(
            "http://localhost:5173/password-recovery#reset_id=$RESET_ID&token=$RESET_TOKEN",
            delivery.link.toString(),
        )
        assertEquals("<recovery.$EVENT_ID@notifications.discordia>", delivery.messageId)
    }

    @Test
    fun doesNotClaimOrSendAnEventAlreadyExpiredAtIntake() {
        val store = RecordingStore(acceptance = RecoveryJobAcceptance.EXPIRED)
        val deliveries = mutableListOf<Delivery>()

        val outcome = service(store = store, deliveries = deliveries).handle(EVENT)

        assertEquals(RecoveryEmailOutcome.EXPIRED, outcome)
        assertTrue(store.claimed.isEmpty())
        assertTrue(deliveries.isEmpty())
        assertTrue(store.completions.isEmpty())
    }

    @Test
    fun expiresAJobThatElapsedBeforeClaim() {
        val store = RecordingStore(claim = RecoveryJobClaim.Expired)

        val outcome = service(store = store).handle(EVENT)

        assertEquals(RecoveryEmailOutcome.EXPIRED, outcome)
        assertTrue(store.completions.isEmpty())
    }

    @Test
    fun treatsATerminalOrCurrentlyOwnedDuplicateAsAlreadyProcessed() {
        val store =
            RecordingStore(
                acceptance = RecoveryJobAcceptance.DUPLICATE,
                claim = RecoveryJobClaim.Unavailable,
            )

        val outcome = service(store = store).handle(EVENT)

        assertEquals(RecoveryEmailOutcome.ALREADY_PROCESSED, outcome)
        assertTrue(store.completions.isEmpty())
    }

    @Test
    fun rechecksExpiryAfterOpeningContentAndBeforeStartingSmtp() {
        val store = RecordingStore(claim = RecoveryJobClaim.Claimed(CLAIM), expired = true)
        val deliveries = mutableListOf<Delivery>()

        val outcome = service(store = store, deliveries = deliveries).handle(EVENT)

        assertEquals(RecoveryEmailOutcome.EXPIRED, outcome)
        assertTrue(deliveries.isEmpty())
        assertEquals(
            listOf(Completion(RecoveryAttemptCompletion.EXPIRED, "expired_before_smtp")),
            store.completions,
        )
    }

    @Test
    fun recordsInvalidProtectedContentAsAPermanentFailure() {
        val store = RecordingStore(claim = RecoveryJobClaim.Claimed(CLAIM))
        val invalid = InvalidRecoveryEnvelopeException("invalid")
        val service = service(store = store, opener = RecoveryEnvelopeOpener { throw invalid })

        val thrown = assertFailsWith<PermanentRecoveryEmailException> { service.handle(EVENT) }

        assertEquals(invalid, thrown.cause)
        assertEquals(
            listOf(
                Completion(RecoveryAttemptCompletion.PERMANENT_FAILURE, "invalid_recovery_envelope")
            ),
            store.completions,
        )
    }

    @Test
    fun recordsAnUnconfirmedSmtpResultAsUnknown() {
        val store = RecordingStore(claim = RecoveryJobClaim.Claimed(CLAIM))
        val transport =
            RecoveryEmailTransportException(
                RecoveryEmailTransportFailureKind.UNKNOWN,
                "smtp failed",
                IllegalStateException(),
            )
        val service =
            service(store = store, sender = RecoveryEmailSender { _, _, _, _ -> throw transport })

        val thrown = assertFailsWith<PermanentRecoveryEmailException> { service.handle(EVENT) }

        assertEquals(transport, thrown.cause)
        assertEquals(
            listOf(Completion(RecoveryAttemptCompletion.UNKNOWN, "smtp_result_unknown")),
            store.completions,
        )
    }

    @Test
    fun schedulesKnownTransientFailureWithPersistedBackoff() {
        val store = RecordingStore(claim = RecoveryJobClaim.Claimed(CLAIM))
        val transport =
            RecoveryEmailTransportException(
                RecoveryEmailTransportFailureKind.TRANSIENT,
                "smtp unavailable",
                IllegalStateException(),
            )
        val service =
            service(store = store, sender = RecoveryEmailSender { _, _, _, _ -> throw transport })

        val outcome = service.handle(EVENT)

        assertEquals(RecoveryEmailOutcome.RETRY_SCHEDULED, outcome)
        assertEquals(
            listOf(
                Completion(
                    RecoveryAttemptCompletion.TRANSIENT_FAILURE,
                    "smtp_transient_failure",
                    RecoveryJobDisposition.RETRY,
                    Duration.ofSeconds(1),
                )
            ),
            store.completions,
        )
    }

    @Test
    fun expiresTransientWorkWhenBackoffWouldReachExpiry() {
        val store =
            RecordingStore(
                claim = RecoveryJobClaim.Claimed(CLAIM),
                retryResolution = RecoveryJobDisposition.EXPIRED,
            )
        val transport =
            RecoveryEmailTransportException(
                RecoveryEmailTransportFailureKind.TRANSIENT,
                "smtp unavailable",
                IllegalStateException(),
            )
        val service =
            service(store = store, sender = RecoveryEmailSender { _, _, _, _ -> throw transport })

        val outcome = service.handle(EVENT)

        assertEquals(RecoveryEmailOutcome.EXPIRED, outcome)
        assertEquals(RecoveryJobDisposition.RETRY, store.completions.single().job)
        assertEquals(Duration.ofSeconds(1), store.completions.single().retryDelay)
    }

    @Test
    fun terminalizesTransientFailureAfterFifthAttempt() {
        val fifthClaim = CLAIM.copy(attemptNumber = 5)
        val store = RecordingStore(claim = RecoveryJobClaim.Claimed(fifthClaim))
        val transport =
            RecoveryEmailTransportException(
                RecoveryEmailTransportFailureKind.TRANSIENT,
                "smtp unavailable",
                IllegalStateException(),
            )
        val service =
            service(store = store, sender = RecoveryEmailSender { _, _, _, _ -> throw transport })

        assertFailsWith<PermanentRecoveryEmailException> { service.handle(EVENT) }

        assertEquals(RecoveryJobDisposition.FAILED, store.completions.single().job)
        assertEquals("smtp_attempts_exhausted", store.completions.single().outcomeCode)
    }

    @Test
    fun processesOneDatabaseOwnedRetryWithoutAcceptingAnotherEvent() {
        val store =
            RecordingStore(nextClaim = RecoveryJobClaim.Claimed(CLAIM.copy(attemptNumber = 2)))
        val deliveries = mutableListOf<Delivery>()

        val processed = service(store = store, deliveries = deliveries).retryNext()

        assertTrue(processed)
        assertTrue(store.accepted.isEmpty())
        assertEquals(1, deliveries.size)
        assertEquals("<recovery.$EVENT_ID@notifications.discordia>", deliveries.single().messageId)
    }

    @Test
    fun translatesConflictingDuplicatesWithoutClaimingThem() {
        val store = RecordingStore(conflict = true)

        val thrown =
            assertFailsWith<PermanentRecoveryEmailException> {
                service(store = store).handle(EVENT)
            }

        assertTrue(thrown.cause is RecoveryJobConflictException)
        assertTrue(store.claimed.isEmpty())
    }

    private fun service(
        store: RecordingStore,
        opener: RecoveryEnvelopeOpener = RecoveryEnvelopeOpener { CONTENT },
        sender: RecoveryEmailSender? = null,
        deliveries: MutableList<Delivery> = mutableListOf(),
    ): RecoveryEmailService =
        RecoveryEmailService(
            store = store,
            envelopeOpener = opener,
            sender =
                sender
                    ?: RecoveryEmailSender { recipient, link, expiresAt, messageId ->
                        deliveries += Delivery(recipient, link, expiresAt, messageId)
                    },
            recoveryLinkBase = URI.create("http://localhost:5173/password-recovery"),
            leaseDuration = Duration.ofSeconds(30),
        )

    private class RecordingStore(
        private val acceptance: RecoveryJobAcceptance = RecoveryJobAcceptance.ACCEPTED,
        private val claim: RecoveryJobClaim = RecoveryJobClaim.Unavailable,
        private val nextClaim: RecoveryJobClaim = RecoveryJobClaim.Unavailable,
        private val conflict: Boolean = false,
        private val expired: Boolean = false,
        private val retryResolution: RecoveryJobDisposition = RecoveryJobDisposition.RETRY,
    ) : RecoveryEmailStore {
        val accepted = mutableListOf<PasswordRecoveryRequestedEvent>()
        val claimed = mutableListOf<UUID>()
        val completions = mutableListOf<Completion>()

        override fun accept(event: PasswordRecoveryRequestedEvent): RecoveryJobAcceptance {
            if (conflict) throw RecoveryJobConflictException("conflict")
            accepted += event
            return acceptance
        }

        override fun claim(
            sourceEventId: UUID,
            leaseId: UUID,
            leaseDuration: Duration,
        ): RecoveryJobClaim {
            claimed += sourceEventId
            assertEquals(Duration.ofSeconds(30), leaseDuration)
            return claim
        }

        override fun claimNext(leaseId: UUID, leaseDuration: Duration): RecoveryJobClaim {
            assertEquals(Duration.ofSeconds(30), leaseDuration)
            return nextClaim
        }

        override fun isExpired(claim: ClaimedRecoveryEmail): Boolean = expired

        override fun complete(
            claim: ClaimedRecoveryEmail,
            completion: RecoveryCompletion,
        ): RecoveryJobDisposition {
            completions +=
                Completion(
                    completion.attempt,
                    completion.outcomeCode,
                    completion.job,
                    completion.retryDelay,
                )
            return if (completion.job == RecoveryJobDisposition.RETRY) {
                retryResolution
            } else {
                completion.job
            }
        }
    }

    private data class Completion(
        val completion: RecoveryAttemptCompletion,
        val outcomeCode: String,
        val job: RecoveryJobDisposition = defaultJobDisposition(completion),
        val retryDelay: Duration? = null,
    )

    private data class Delivery(
        val recipient: String,
        val link: URI,
        val expiresAt: Instant,
        val messageId: String,
    )

    companion object {
        private fun defaultJobDisposition(
            completion: RecoveryAttemptCompletion
        ): RecoveryJobDisposition =
            when (completion) {
                RecoveryAttemptCompletion.SENT -> RecoveryJobDisposition.SENT
                RecoveryAttemptCompletion.EXPIRED -> RecoveryJobDisposition.EXPIRED
                RecoveryAttemptCompletion.TRANSIENT_FAILURE -> RecoveryJobDisposition.RETRY
                RecoveryAttemptCompletion.PERMANENT_FAILURE,
                RecoveryAttemptCompletion.UNKNOWN -> RecoveryJobDisposition.FAILED
            }

        private val NOW = Instant.parse("2026-09-15T12:00:00Z")
        private val EVENT_ID = UUID.fromString("00000000-0000-0000-0000-000000000101")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000102")
        private val RESET_ID = UUID.fromString("00000000-0000-0000-0000-000000000103")
        private val ATTEMPT_ID = UUID.fromString("00000000-0000-0000-0000-000000000104")
        private val LEASE_ID = UUID.fromString("00000000-0000-0000-0000-000000000105")
        private val RESET_TOKEN = Base64Url.encode(ByteArray(32) { 7 })
        private val ENVELOPE =
            ProtectedRecoveryEnvelope(
                version = 1,
                keyId = "recovery-key-v1",
                nonce = Base64Url.encode(ByteArray(12)),
                ciphertext = Base64Url.encode(ByteArray(16)),
            )
        private val EVENT =
            PasswordRecoveryRequestedEvent(
                id = EVENT_ID,
                type = EventTypes.PASSWORD_RECOVERY_REQUESTED,
                occurredAt = NOW.minusSeconds(1),
                payload =
                    PasswordRecoveryRequestedPayload(
                        userId = USER_ID,
                        resetId = RESET_ID,
                        expiresAt = NOW.plusSeconds(3600),
                        protectedEnvelope = ENVELOPE,
                    ),
            )
        private val CLAIM =
            ClaimedRecoveryEmail(
                sourceEventId = EVENT_ID,
                userId = USER_ID,
                resetId = RESET_ID,
                expiresAt = NOW.plusSeconds(3600),
                protectedEnvelope = ENVELOPE,
                attemptId = ATTEMPT_ID,
                attemptNumber = 1,
                leaseId = LEASE_ID,
            )
        private val CONTENT = RecoveryEmailContent("learner@example.com", RESET_TOKEN)
    }
}
