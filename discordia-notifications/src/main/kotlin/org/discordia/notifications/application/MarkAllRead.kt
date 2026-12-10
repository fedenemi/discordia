package org.discordia.notifications.application

import java.util.UUID
import org.slf4j.LoggerFactory

/** Trusted Gateway identity for the global mark-all operation. */
data class MarkAllReadCommand(val userId: UUID)

/** Active local membership scope returned by the bounded scope traversal. */
data class MarkAllReadScope(val serverId: UUID, val membershipId: UUID)

/** One membership-scoped batch of channels whose projected cutoffs should be advanced. */
data class MarkAllReadBatch(
    val userId: UUID,
    val serverId: UUID,
    val membershipId: UUID,
    val channelIds: List<UUID>,
) {
    init {
        require(channelIds.isNotEmpty()) { "channel batch must not be empty" }
        require(channelIds.size <= MAX_CHANNEL_BATCH_SIZE) {
            "channel batch must contain at most $MAX_CHANNEL_BATCH_SIZE channels"
        }
    }

    private companion object {
        private const val MAX_CHANNEL_BATCH_SIZE = 100
    }
}

/** Persistence boundary for keyset traversal and independently committed read batches. */
interface MarkAllReadStore {
    fun findActiveScopes(userId: UUID, afterServerId: UUID?, limit: Int): List<MarkAllReadScope>

    fun advance(batch: MarkAllReadBatch)
}

/** Application boundary used by the global mark-all transport. */
fun interface MarkAllReadHandler {
    fun markAll(command: MarkAllReadCommand)
}

/**
 * Traverses local active memberships, resolves complete current Servers visibility, and advances
 * projected activity in bounded transactions. Provider calls happen before each persistence call,
 * so a later failure does not roll back batches that have already committed.
 */
class MarkAllRead(
    private val visibility: ServerUnreadVisibilityPort,
    private val store: MarkAllReadStore,
) : MarkAllReadHandler {
    override fun markAll(command: MarkAllReadCommand) {
        var afterServerId: UUID? = null
        var servers = 0

        while (true) {
            val scopes = callProjection {
                store.findActiveScopes(
                    userId = command.userId,
                    afterServerId = afterServerId,
                    limit = MAX_SCOPE_PAGE_SIZE,
                )
            }
            scopes.forEach { scope -> processScope(command.userId, scope) }
            servers += scopes.size
            if (scopes.size < MAX_SCOPE_PAGE_SIZE) break
            afterServerId = scopes.last().serverId
        }
        logger.info("Mark-all-read completed: user_id={} servers={}", command.userId, servers)
    }

    private fun processScope(userId: UUID, scope: MarkAllReadScope) {
        val decision = callDependency {
            visibility.visibleTextChannels(
                ServerUnreadVisibilityRequest(userId = userId, serverId = scope.serverId)
            )
        }

        when (decision) {
            ServerUnreadVisibilityDecision.Denied -> return
            is ServerUnreadVisibilityDecision.Allowed -> {
                if (decision.serverId != scope.serverId) {
                    throw DependencyUnavailableException(
                        IllegalStateException("Servers returned a different server identity")
                    )
                }

                decision.textChannelIds.chunked(MAX_CHANNEL_BATCH_SIZE).forEach { channelIds ->
                    callProjection {
                        store.advance(
                            MarkAllReadBatch(
                                userId = userId,
                                serverId = scope.serverId,
                                membershipId = decision.membershipId,
                                channelIds = channelIds,
                            )
                        )
                    }
                }
            }
        }
    }

    /** Converts unexpected Servers failures into the one safe dependency classification. */
    private fun <T> callDependency(call: () -> T): T =
        try {
            call()
        } catch (failure: DependencyUnavailableException) {
            throw failure
        } catch (failure: RuntimeException) {
            throw DependencyUnavailableException(failure)
        }

    /** Preserves projection synchronization failures while scrubbing local persistence errors. */
    private fun <T> callProjection(call: () -> T): T =
        try {
            call()
        } catch (failure: ProjectionSynchronizationException) {
            throw failure
        } catch (failure: DependencyUnavailableException) {
            throw failure
        } catch (failure: RuntimeException) {
            throw DependencyUnavailableException(failure)
        }

    private companion object {
        private val logger = LoggerFactory.getLogger(MarkAllRead::class.java)
        private const val MAX_SCOPE_PAGE_SIZE = 100
        private const val MAX_CHANNEL_BATCH_SIZE = 100
    }
}
