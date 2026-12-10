package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MessageCreatedPayload
import org.junit.jupiter.api.Test
import org.springframework.dao.TransientDataAccessResourceException

class ChannelActivityServiceTests {

    @Test
    fun passesServerChannelSequenceAndMessageTimestampToStore() {
        val store = RecordingStore()
        val service = ChannelActivityService(store)

        val outcome = service.handle(EVENT)

        assertEquals(ChannelActivityUpdateOutcome.ADVANCED, outcome)
        assertEquals(
            RecordedWrite(SERVER_ID, CHANNEL_ID, 7, MESSAGE_CREATED_AT),
            store.writes.single(),
        )
    }

    @Test
    fun preservesNoOpStoreOutcome() {
        val service =
            ChannelActivityService(RecordingStore(outcome = ChannelActivityUpdateOutcome.UNCHANGED))

        assertEquals(ChannelActivityUpdateOutcome.UNCHANGED, service.handle(EVENT))
    }

    @Test
    fun classifiesServerIdentityConflictAsPermanent() {
        val conflict = ChannelServerConflictException("channel belongs to another server")
        val service = ChannelActivityService(RecordingStore(failure = conflict))

        val thrown = assertFailsWith<PermanentChannelActivityException> { service.handle(EVENT) }

        assertSame(conflict, thrown.cause)
    }

    @Test
    fun propagatesTransientPersistenceFailureForRetry() {
        val transient = TransientDataAccessResourceException("database unavailable")
        val service = ChannelActivityService(RecordingStore(failure = transient))

        val thrown = assertFailsWith<TransientDataAccessResourceException> { service.handle(EVENT) }

        assertSame(transient, thrown)
    }

    private class RecordingStore(
        private val outcome: ChannelActivityUpdateOutcome = ChannelActivityUpdateOutcome.ADVANCED,
        private val failure: RuntimeException? = null,
    ) : ChannelActivityStore {
        val writes = mutableListOf<RecordedWrite>()

        override fun record(
            serverId: UUID,
            channelId: UUID,
            sequence: Long,
            latestMessageAt: Instant,
        ): ChannelActivityUpdateOutcome {
            failure?.let { throw it }
            writes += RecordedWrite(serverId, channelId, sequence, latestMessageAt)
            return outcome
        }
    }

    private data class RecordedWrite(
        val serverId: UUID,
        val channelId: UUID,
        val sequence: Long,
        val latestMessageAt: Instant,
    )

    companion object {
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val MESSAGE_CREATED_AT = Instant.parse("2025-01-02T03:04:05Z")
        private val EVENT =
            EventEnvelope(
                id = UUID.fromString("00000000-0000-0000-0000-000000000005"),
                type = EventTypes.MESSAGE_CREATED,
                occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
                payload =
                    MessageCreatedPayload(
                        serverId = SERVER_ID,
                        channelId = CHANNEL_ID,
                        messageId = UUID.fromString("00000000-0000-0000-0000-000000000003"),
                        authorId = UUID.fromString("00000000-0000-0000-0000-000000000004"),
                        sequence = 7,
                        createdAt = MESSAGE_CREATED_AT,
                    ),
            )
    }
}
