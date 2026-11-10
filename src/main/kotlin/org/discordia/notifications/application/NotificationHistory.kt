package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

const val NOTIFICATION_HISTORY_DAYS = 30

/** Creation metadata only; opening the conversation is authorized by its owning service again. */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class NotificationHistoryItem(
    val id: UUID,
    val serverId: UUID,
    val channelId: UUID,
    val sequence: String,
    val createdAt: Instant,
)

/** Local eligibility is computed after the raw page limit; it is never a public response field. */
data class NotificationHistoryCandidate(
    val item: NotificationHistoryItem,
    val membershipId: UUID,
    val locallyVisible: Boolean = true,
)

data class NotificationHistoryCandidatePage(
    val items: List<NotificationHistoryCandidate>,
    val nextCursor: UUID?,
)

/** A filtered page can be empty with a continuation; that does not establish global emptiness. */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class NotificationHistoryPage(
    val items: List<NotificationHistoryItem>,
    val nextCursor: UUID?,
    val lookbackDays: Int = NOTIFICATION_HISTORY_DAYS,
)

class NotificationHistoryCursorException : RuntimeException("History cursor is unavailable")

/** Local bounded reads/retention; external authority must never run inside these transactions. */
interface NotificationHistoryStore {
    fun candidates(userId: UUID, limit: Int, cursor: UUID?): NotificationHistoryCandidatePage

    fun visible(
        userId: UUID,
        items: List<NotificationHistoryCandidate>,
    ): List<NotificationHistoryItem>

    fun purgeExpired(): Int
}

/**
 * Combines one bounded candidate page with current Servers authority, then repeats the local
 * incarnation fence. These are separate snapshots, not a distributed transaction. Unknown authority
 * fails closed; denial filters rows without changing cursor progress or read state.
 */
class GetNotificationHistory(
    private val visibility: ServerUnreadVisibilityPort,
    private val store: NotificationHistoryStore,
) {
    fun get(userId: UUID, limit: Int, cursor: UUID?): NotificationHistoryPage {
        require(limit in 1..50)
        val candidates = projection { store.candidates(userId, limit, cursor) }
        val deadline = System.nanoTime() + 4_000_000_000L
        val allowed =
            candidates.items
                .filter { it.locallyVisible }
                .groupBy { it.item.serverId }
                .flatMap { (serverId, items) ->
                    val decision = authorize(userId, serverId, deadline)
                    if (decision is ServerUnreadVisibilityDecision.Allowed) {
                        items.filter {
                            it.membershipId == decision.membershipId &&
                                it.item.channelId in decision.textChannelIds
                        }
                    } else emptyList()
                }
        val visible =
            if (allowed.isEmpty()) emptyList() else projection { store.visible(userId, allowed) }
        return NotificationHistoryPage(visible, candidates.nextCursor)
    }

    private fun authorize(
        user: UUID,
        server: UUID,
        deadline: Long,
    ): ServerUnreadVisibilityDecision =
        try {
            if (System.nanoTime() >= deadline) throw DependencyUnavailableException()
            visibility
                .visibleTextChannels(ServerUnreadVisibilityRequest(user, server, deadline))
                .also {
                    if (
                        System.nanoTime() >= deadline ||
                            (it is ServerUnreadVisibilityDecision.Allowed && it.serverId != server)
                    )
                        throw DependencyUnavailableException()
                }
        } catch (failure: RuntimeException) {
            throw DependencyUnavailableException(failure)
        }

    private fun <T> projection(read: () -> T): T =
        try {
            read()
        } catch (failure: NotificationHistoryCursorException) {
            throw failure
        } catch (failure: RuntimeException) {
            throw DependencyUnavailableException(failure)
        }
}
