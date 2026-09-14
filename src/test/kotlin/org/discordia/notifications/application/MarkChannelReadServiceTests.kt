package org.discordia.notifications.application

import java.net.http.HttpTimeoutException
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertSame
import org.junit.jupiter.api.Test
import org.springframework.transaction.support.TransactionSynchronizationManager

class MarkChannelReadServiceTests {

    @Test
    fun authorizesBeforeConfirmingAndPersistsAuthoritativeScope() {
        val calls = mutableListOf<String>()
        val access = RecordingAccessPort(calls = calls)
        val committed = RecordingSequencePort(calls = calls)
        val store = RecordingStore(calls = calls)

        val result = MarkChannelReadService(access, committed, store).markRead(COMMAND)

        assertEquals(ChannelReadAdvanceResult(ChannelReadAdvanceOutcome.ADVANCED, 42), result)
        assertEquals(listOf("servers", "communications", "persistence"), calls)
        assertEquals(ChannelAccessRequest(USER_ID, SERVER_ID, CHANNEL_ID), access.requests.single())
        assertEquals(SequenceRequest(SERVER_ID, CHANNEL_ID, 42), committed.requests.single())
        assertEquals(
            StoreWrite(USER_ID, SERVER_ID, MEMBERSHIP_ID, 7, CHANNEL_ID, 42),
            store.writes.single(),
        )
    }

    @Test
    fun deniedAccessCallsNeitherCommunicationsNorPersistence() {
        val calls = mutableListOf<String>()
        val committed = RecordingSequencePort(calls = calls)
        val store = RecordingStore(calls = calls)
        val service =
            MarkChannelReadService(
                RecordingAccessPort(ChannelAccessDecision.Denied, calls),
                committed,
                store,
            )

        assertFailsWith<ChannelAccessDeniedException> { service.markRead(COMMAND) }

        assertEquals(listOf("servers"), calls)
        assertEquals(emptyList(), committed.requests)
        assertEquals(emptyList(), store.writes)
    }

    @Test
    fun rejectedCommittedSequenceNeverMutatesState() {
        val store = RecordingStore()
        val service =
            MarkChannelReadService(
                RecordingAccessPort(),
                RecordingSequencePort(CommittedChannelSequenceDecision.Rejected),
                store,
            )

        assertFailsWith<ReadStateConflictException> { service.markRead(COMMAND) }

        assertEquals(emptyList(), store.writes)
    }

    @Test
    fun contradictoryUpstreamServerChannelOrSequenceNeverMutatesState() {
        val contradictions =
            listOf(
                CommittedChannelSequenceDecision.Committed(OTHER_SERVER_ID, CHANNEL_ID, 42),
                CommittedChannelSequenceDecision.Committed(SERVER_ID, OTHER_CHANNEL_ID, 42),
                CommittedChannelSequenceDecision.Committed(SERVER_ID, CHANNEL_ID, 41),
            )

        contradictions.forEach { response ->
            val store = RecordingStore()
            val service =
                MarkChannelReadService(
                    RecordingAccessPort(),
                    RecordingSequencePort(response),
                    store,
                )

            assertFailsWith<DependencyUnavailableException>(response.toString()) {
                service.markRead(COMMAND)
            }
            assertEquals(emptyList(), store.writes, response.toString())
        }
    }

    @Test
    fun contradictoryServersServerIdMapsToSafeFailureWithoutDownstreamCalls() {
        val calls = mutableListOf<String>()
        val committed = RecordingSequencePort(calls = calls)
        val store = RecordingStore(calls = calls)
        val service =
            MarkChannelReadService(
                RecordingAccessPort(
                    decision =
                        ChannelAccessDecision.Allowed(
                            OTHER_SERVER_ID,
                            MEMBERSHIP_ID,
                            accessVersion = 7,
                        ),
                    calls = calls,
                ),
                committed,
                store,
            )

        val failure = assertFailsWith<DependencyUnavailableException> { service.markRead(COMMAND) }

        assertEquals("Dependency unavailable", failure.message)
        assertEquals(listOf("servers"), calls)
        assertEquals(emptyList(), committed.requests)
        assertEquals(emptyList(), store.writes)
    }

    @Test
    fun dependencyTimeoutMapsToSafeFailureWithoutPersistence() {
        val timeout = HttpTimeoutException("http://internal.example:8080 secret-token")
        val safeFailure = DependencyUnavailableException(timeout)
        val store = RecordingStore()
        val service =
            MarkChannelReadService(
                RecordingAccessPort(failure = safeFailure),
                RecordingSequencePort(),
                store,
            )

        val thrown = assertFailsWith<DependencyUnavailableException> { service.markRead(COMMAND) }

        assertSame(safeFailure, thrown)
        assertSame(timeout, thrown.cause)
        assertEquals("Dependency unavailable", thrown.message)
        assertFalse(thrown.message.orEmpty().contains("internal.example"))
        assertEquals(emptyList(), store.writes)
    }

    @Test
    fun malformedUpstreamSuccessMapsToSafeFailureWithoutPersistence() {
        val malformed = IllegalArgumentException("upstream JSON contained password=secret")
        val safeFailure = DependencyUnavailableException(malformed)
        val store = RecordingStore()
        val service =
            MarkChannelReadService(
                RecordingAccessPort(),
                RecordingSequencePort(failure = safeFailure),
                store,
            )

        val thrown = assertFailsWith<DependencyUnavailableException> { service.markRead(COMMAND) }

        assertSame(safeFailure, thrown)
        assertSame(malformed, thrown.cause)
        assertEquals("Dependency unavailable", thrown.message)
        assertEquals(emptyList(), store.writes)
    }

    @Test
    fun unexpectedPersistenceFailureMapsToSafeDependencyFailure() {
        val databaseFailure = IllegalStateException("jdbc://notifications password=secret")

        val failure =
            assertFailsWith<DependencyUnavailableException> {
                MarkChannelReadService(
                        RecordingAccessPort(),
                        RecordingSequencePort(),
                        RecordingStore(failure = databaseFailure),
                    )
                    .markRead(COMMAND)
            }

        assertEquals("Dependency unavailable", failure.message)
        assertEquals(databaseFailure, failure.cause)
        assertFalse(failure.message.orEmpty().contains("jdbc://"))
        assertFalse(failure.message.orEmpty().contains("password"))
    }

    @Test
    fun effectiveStoredProgressIsReturnedUnchangedByTheService() {
        val expected = ChannelReadAdvanceResult(ChannelReadAdvanceOutcome.UNCHANGED, 57)

        val result =
            MarkChannelReadService(
                    RecordingAccessPort(),
                    RecordingSequencePort(),
                    RecordingStore(result = expected),
                )
                .markRead(COMMAND)

        assertEquals(expected, result)
    }

    @Test
    fun externalCallsCompleteBeforeTheTransactionalStoreBoundary() {
        val access =
            RecordingAccessPort(
                assertion = {
                    assertFalse(TransactionSynchronizationManager.isActualTransactionActive())
                }
            )
        val committed =
            RecordingSequencePort(
                assertion = {
                    assertFalse(TransactionSynchronizationManager.isActualTransactionActive())
                }
            )

        MarkChannelReadService(access, committed, RecordingStore()).markRead(COMMAND)

        assertEquals(1, access.requests.size)
        assertEquals(1, committed.requests.size)
    }

    private class RecordingAccessPort(
        private val decision: ChannelAccessDecision = ALLOWED,
        private val calls: MutableList<String> = mutableListOf(),
        private val failure: Throwable? = null,
        private val assertion: () -> Unit = {},
    ) : ChannelAccessDecisionPort {
        val requests = mutableListOf<ChannelAccessRequest>()

        override fun decide(request: ChannelAccessRequest): ChannelAccessDecision {
            assertion()
            calls += "servers"
            requests += request
            failure?.let { throw it }
            return decision
        }
    }

    private class RecordingSequencePort(
        private val decision: CommittedChannelSequenceDecision = COMMITTED,
        private val calls: MutableList<String> = mutableListOf(),
        private val failure: Throwable? = null,
        private val assertion: () -> Unit = {},
    ) : CommittedChannelSequencePort {
        val requests = mutableListOf<SequenceRequest>()

        override fun confirm(
            request: CommittedChannelSequenceRequest
        ): CommittedChannelSequenceDecision {
            assertion()
            calls += "communications"
            requests += SequenceRequest(request.serverId, request.channelId, request.sequence)
            failure?.let { throw it }
            return decision
        }
    }

    private class RecordingStore(
        private val result: ChannelReadAdvanceResult =
            ChannelReadAdvanceResult(ChannelReadAdvanceOutcome.ADVANCED, 42),
        private val calls: MutableList<String> = mutableListOf(),
        private val failure: RuntimeException? = null,
    ) : ChannelReadStore {
        val writes = mutableListOf<StoreWrite>()

        override fun advance(
            userId: UUID,
            serverId: UUID,
            membershipId: UUID,
            accessVersion: Long,
            channelId: UUID,
            sequence: Long,
        ): ChannelReadAdvanceResult {
            calls += "persistence"
            writes += StoreWrite(userId, serverId, membershipId, accessVersion, channelId, sequence)
            failure?.let { throw it }
            return result
        }
    }

    private data class SequenceRequest(val serverId: UUID, val channelId: UUID, val sequence: Long)

    private data class StoreWrite(
        val userId: UUID,
        val serverId: UUID,
        val membershipId: UUID,
        val accessVersion: Long,
        val channelId: UUID,
        val sequence: Long,
    )

    companion object {
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val OTHER_SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000012")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val OTHER_CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000014")
        private val COMMAND = MarkChannelReadCommand(USER_ID, SERVER_ID, CHANNEL_ID, 42)
        private val ALLOWED =
            ChannelAccessDecision.Allowed(SERVER_ID, MEMBERSHIP_ID, accessVersion = 7)
        private val COMMITTED =
            CommittedChannelSequenceDecision.Committed(SERVER_ID, CHANNEL_ID, sequence = 42)
    }
}
