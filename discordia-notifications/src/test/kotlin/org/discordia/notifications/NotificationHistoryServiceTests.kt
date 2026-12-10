package org.discordia.notifications

import java.time.Instant
import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.junit.jupiter.api.Test
import org.springframework.transaction.support.TransactionSynchronizationManager

class NotificationHistoryServiceTests {
    @Test
    fun denialAndMembershipReplacementFilterRowsButUncertainAuthorityNeverBecomesEmpty() {
        val item =
            NotificationHistoryCandidate(
                NotificationHistoryItem(UUID.randomUUID(), SERVER, CHANNEL, "7", Instant.now()),
                MEMBERSHIP,
            )
        val cursor = UUID.randomUUID()
        val store =
            object : NotificationHistoryStore {
                override fun candidates(userId: UUID, limit: Int, cursor: UUID?) =
                    NotificationHistoryCandidatePage(listOf(item), nextCursor = null)

                override fun visible(
                    userId: UUID,
                    items: List<NotificationHistoryCandidate>,
                ): List<NotificationHistoryItem> =
                    error("unauthorized candidates must not reach the local read")

                override fun purgeExpired() = 0
            }
        val denied =
            GetNotificationHistory(
                ServerUnreadVisibilityPort { ServerUnreadVisibilityDecision.Denied },
                store,
            )
        assertTrue(denied.get(USER, 25, null).items.isEmpty())
        val replaced =
            GetNotificationHistory(
                ServerUnreadVisibilityPort {
                    ServerUnreadVisibilityDecision.Allowed(
                        SERVER,
                        UUID.randomUUID(),
                        2,
                        listOf(CHANNEL),
                    )
                },
                store,
            )
        assertTrue(replaced.get(USER, 25, cursor).items.isEmpty())
        val unavailable =
            GetNotificationHistory(
                ServerUnreadVisibilityPort { throw IllegalStateException("provider unavailable") },
                store,
            )
        assertFailsWith<DependencyUnavailableException> { unavailable.get(USER, 25, null) }
        val foreign =
            GetNotificationHistory(
                ServerUnreadVisibilityPort {
                    ServerUnreadVisibilityDecision.Allowed(
                        UUID.randomUUID(),
                        MEMBERSHIP,
                        1,
                        listOf(CHANNEL),
                    )
                },
                store,
            )
        assertFailsWith<DependencyUnavailableException> { foreign.get(USER, 25, null) }
    }

    @Test
    fun anExpiredSharedDeadlinePreventsAnotherProviderRequest() {
        var authenticated = 0
        val adapter =
            org.discordia.notifications.integration.HttpServerUnreadVisibilityAdapter(
                java.net.URI.create("http://127.0.0.1:1/visibility"),
                java.net.http.HttpClient.newBuilder()
                    .connectTimeout(java.time.Duration.ofMillis(50))
                    .build(),
                java.time.Duration.ofMillis(50),
                java.time.Duration.ofSeconds(4),
                org.discordia.notifications.integration.InternalRequestAuthenticator {
                    authenticated++
                },
                tools.jackson.databind.json.JsonMapper.builder().findAndAddModules().build(),
                org.discordia.notifications.integration.ProviderCallGuard(
                    org.discordia.notifications.integration.ProviderCircuitBreaker(
                        "Servers",
                        5,
                        java.time.Duration.ofSeconds(10),
                    ),
                    org.discordia.notifications.integration.ProviderRetryPolicy(
                        3,
                        java.time.Duration.ofMillis(100),
                        java.time.Duration.ofSeconds(1),
                    ),
                ),
                16384,
            )
        assertFailsWith<DependencyUnavailableException> {
            adapter.visibleTextChannels(
                ServerUnreadVisibilityRequest(USER, SERVER, System.nanoTime() - 1)
            )
        }
        assertEquals(0, authenticated)
    }

    @Test
    fun filtersCurrentAuthorityOncePerServerBeforeLocalMembershipRefencing() {
        val shown = NotificationHistoryItem(UUID.randomUUID(), SERVER, CHANNEL, "7", Instant.now())
        val hidden = shown.copy(id = UUID.randomUUID(), channelId = UUID.randomUUID())
        val candidates = listOf(shown, hidden).map { NotificationHistoryCandidate(it, MEMBERSHIP) }
        val cursor = hidden.id
        val calls = mutableListOf<ServerUnreadVisibilityRequest>()
        var locallyChecked = emptyList<NotificationHistoryCandidate>()
        val store =
            object : NotificationHistoryStore {
                override fun candidates(userId: UUID, limit: Int, cursor: UUID?) =
                    NotificationHistoryCandidatePage(candidates, nextCursor = hidden.id)

                override fun visible(
                    userId: UUID,
                    items: List<NotificationHistoryCandidate>,
                ): List<NotificationHistoryItem> {
                    locallyChecked = items
                    return items.map { it.item }
                }

                override fun purgeExpired() = 0
            }
        val service =
            GetNotificationHistory(
                ServerUnreadVisibilityPort { request ->
                    assertFalse(TransactionSynchronizationManager.isActualTransactionActive())
                    calls.add(request)
                    ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, listOf(CHANNEL))
                },
                store,
            )
        val page = service.get(USER, 25, null)
        assertEquals(listOf(shown), page.items)
        assertEquals(cursor, page.nextCursor)
        assertEquals(30, page.lookbackDays)
        assertEquals(1, calls.size)
        assertNotNull(calls.single().deadlineNanos)
        assertEquals(listOf(candidates.first()), locallyChecked)
    }
}
