package org.discordia.notifications.application

import java.net.URI
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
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
            listOf(Completion(RecoveryAttemptCompletion.SENT, "smtp_accepted", NOW)),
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
        val store = RecordingStore(claim = RecoveryJobClaim.Claimed(CLAIM))
        val deliveries = mutableListOf<Delivery>()
        val clock = SequenceClock(NOW, NOW, CLAIM.expiresAt, CLAIM.expiresAt)

        val outcome = service(store = store, deliveries = deliveries, clock = clock).handle(EVENT)

        assertEquals(RecoveryEmailOutcome.EXPIRED, outcome)
        assertTrue(deliveries.isEmpty())
        assertEquals(
            listOf(
                Completion(
                    RecoveryAttemptCompletion.EXPIRED,
                    "expired_before_smtp",
                    CLAIM.expiresAt,
                )
            ),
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
                Completion(
                    RecoveryAttemptCompletion.PERMANENT_FAILURE,
                    "invalid_recovery_envelope",
                    NOW,
                )
            ),
            store.completions,
        )
    }

    @Test
    fun recordsAnUnconfirmedSmtpResultAsUnknown() {
        val store = RecordingStore(claim = RecoveryJobClaim.Claimed(CLAIM))
        val transport = RecoveryEmailTransportException("smtp failed", IllegalStateException())
        val service =
            service(store = store, sender = RecoveryEmailSender { _, _, _, _ -> throw transport })

        val thrown = assertFailsWith<PermanentRecoveryEmailException> { service.handle(EVENT) }

        assertEquals(transport, thrown.cause)
        assertEquals(
            listOf(Completion(RecoveryAttemptCompletion.UNKNOWN, "smtp_result_unknown", NOW)),
            store.completions,
        )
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
        clock: Clock = Clock.fixed(NOW, ZoneOffset.UTC),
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
            clock = clock,
        )

    private class RecordingStore(
        private val acceptance: RecoveryJobAcceptance = RecoveryJobAcceptance.ACCEPTED,
        private val claim: RecoveryJobClaim = RecoveryJobClaim.Unavailable,
        private val conflict: Boolean = false,
    ) : RecoveryEmailStore {
        val accepted = mutableListOf<PasswordRecoveryRequestedEvent>()
        val claimed = mutableListOf<UUID>()
        val completions = mutableListOf<Completion>()

        override fun accept(
            event: PasswordRecoveryRequestedEvent,
            receivedAt: Instant,
        ): RecoveryJobAcceptance {
            if (conflict) throw RecoveryJobConflictException("conflict")
            accepted += event
            assertEquals(NOW, receivedAt)
            return acceptance
        }

        override fun claim(
            sourceEventId: UUID,
            claimedAt: Instant,
            leaseId: UUID,
            leaseExpiresAt: Instant,
        ): RecoveryJobClaim {
            claimed += sourceEventId
            assertEquals(NOW, claimedAt)
            assertEquals(NOW.plusSeconds(30), leaseExpiresAt)
            return claim
        }

        override fun complete(
            claim: ClaimedRecoveryEmail,
            completion: RecoveryAttemptCompletion,
            outcomeCode: String,
            completedAt: Instant,
        ) {
            assertEquals(CLAIM, claim)
            completions += Completion(completion, outcomeCode, completedAt)
        }
    }

    private data class Completion(
        val completion: RecoveryAttemptCompletion,
        val outcomeCode: String,
        val completedAt: Instant,
    )

    private data class Delivery(
        val recipient: String,
        val link: URI,
        val expiresAt: Instant,
        val messageId: String,
    )

    private class SequenceClock(vararg instants: Instant) : Clock() {
        private val remaining = ArrayDeque(instants.toList())

        override fun getZone() = ZoneOffset.UTC

        override fun withZone(zone: java.time.ZoneId): Clock = this

        override fun instant(): Instant = remaining.removeFirst()
    }

    companion object {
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
