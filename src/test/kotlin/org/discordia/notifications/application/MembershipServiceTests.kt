package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MembershipChangedPayload
import org.junit.jupiter.api.Test
import org.springframework.dao.TransientDataAccessResourceException

class MembershipServiceTests {

    @Test
    fun mapsEveryEligibilityFieldToTheStore() {
        val store = RecordingStore()
        val service = MembershipService(store)

        val outcome = service.handle(EVENT)

        assertEquals(MembershipUpdateOutcome.APPLIED, outcome)
        assertEquals(
            RecordedChange(SERVER_ID, USER_ID, MEMBERSHIP_ID, true, 7, CHANGED_AT),
            store.changes.single(),
        )
    }

    @Test
    fun actorIdDoesNotAffectMembershipProjection() {
        val store = RecordingStore()
        val service = MembershipService(store)

        service.handle(EVENT.copy(payload = EVENT.payload.copy(actorId = USER_ID)))
        service.handle(EVENT.copy(payload = EVENT.payload.copy(actorId = ACTOR_ID)))

        assertEquals(2, store.changes.size)
        assertEquals(store.changes[0], store.changes[1])
    }

    @Test
    fun preservesUnchangedStoreOutcome() {
        val service = MembershipService(RecordingStore(MembershipUpdateOutcome.UNCHANGED))

        assertEquals(MembershipUpdateOutcome.UNCHANGED, service.handle(EVENT))
    }

    @Test
    fun classifiesStateConflictAsPermanent() {
        val conflict = MembershipStateConflictException("equal version conflict")
        val service = MembershipService(RecordingStore(failure = conflict))

        val thrown = assertFailsWith<PermanentMembershipException> { service.handle(EVENT) }

        assertSame(conflict, thrown.cause)
    }

    @Test
    fun propagatesTransientStoreFailureForRetry() {
        val transient = TransientDataAccessResourceException("database unavailable")
        val service = MembershipService(RecordingStore(failure = transient))

        val thrown = assertFailsWith<TransientDataAccessResourceException> { service.handle(EVENT) }

        assertSame(transient, thrown)
    }

    private class RecordingStore(
        private val outcome: MembershipUpdateOutcome = MembershipUpdateOutcome.APPLIED,
        private val failure: RuntimeException? = null,
    ) : MembershipStore {
        val changes = mutableListOf<RecordedChange>()

        override fun apply(
            serverId: UUID,
            userId: UUID,
            membershipId: UUID,
            present: Boolean,
            accessVersion: Long,
            changedAt: Instant,
        ): MembershipUpdateOutcome {
            failure?.let { throw it }
            changes +=
                RecordedChange(serverId, userId, membershipId, present, accessVersion, changedAt)
            return outcome
        }
    }

    private data class RecordedChange(
        val serverId: UUID,
        val userId: UUID,
        val membershipId: UUID,
        val present: Boolean,
        val accessVersion: Long,
        val changedAt: Instant,
    )

    companion object {
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val ACTOR_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val CHANGED_AT = Instant.parse("2025-01-02T03:04:05Z")
        private val EVENT =
            EventEnvelope(
                id = UUID.fromString("00000000-0000-0000-0000-000000000005"),
                type = EventTypes.MEMBERSHIP_CHANGED,
                occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
                payload =
                    MembershipChangedPayload(
                        serverId = SERVER_ID,
                        userId = USER_ID,
                        membershipId = MEMBERSHIP_ID,
                        present = true,
                        accessVersion = 7,
                        actorId = ACTOR_ID,
                        changedAt = CHANGED_AT,
                    ),
            )
    }
}
