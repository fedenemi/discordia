package org.discordia.notifications.application

import java.util.UUID

/** Trusted identity and server supplied to the unread snapshot workflow. */
data class GetServerUnreadRequest(
    val userId: UUID,
    val serverId: UUID,
    val includeAlertState: Boolean = false,
)

/** Sorted unread channel IDs owned by one server snapshot. */
data class ServerUnreadSnapshot(
    val serverId: UUID,
    val unreadChannelIds: List<UUID>,
    val alertState: NotificationAlertState? = null,
) {
    val hasUnread: Boolean
        get() = unreadChannelIds.isNotEmpty()
}

/** Request sent to Servers for the caller's current visible text-channel pages. */
data class ServerUnreadVisibilityRequest(val userId: UUID, val serverId: UUID)

/** Authoritative current visibility result returned by Servers. */
sealed interface ServerUnreadVisibilityDecision {
    /** The caller cannot currently access the requested server. */
    data object Denied : ServerUnreadVisibilityDecision

    /** All pages describe one current membership incarnation and access version. */
    data class Allowed(
        val serverId: UUID,
        val membershipId: UUID,
        val accessVersion: Long,
        val textChannelIds: List<UUID>,
    ) : ServerUnreadVisibilityDecision {
        init {
            require(accessVersion > 0) { "access_version must be positive" }
        }
    }
}

/** Reads the complete current Servers visibility snapshot without changing owned state. */
fun interface ServerUnreadVisibilityPort {
    fun visibleTextChannels(request: ServerUnreadVisibilityRequest): ServerUnreadVisibilityDecision
}

/** Reads unread state for one current membership incarnation from Notifications-owned tables. */
fun interface ServerUnreadStore {
    fun findUnread(
        userId: UUID,
        serverId: UUID,
        membershipId: UUID,
        visibleTextChannelIds: List<UUID>,
    ): List<UUID>
}

/** Application boundary used by the server unread transport. */
fun interface ServerUnreadHandler {
    fun getUnread(request: GetServerUnreadRequest): ServerUnreadSnapshot
}

/** Safe public classification for a current Servers authorization denial. */
class ServerUnreadAccessDeniedException : RuntimeException("Server access denied")

/** Coordinates the external visibility decision and the local read-only snapshot query. */
class GetServerUnread(
    private val visibility: ServerUnreadVisibilityPort,
    private val store: ServerUnreadStore,
    private val mutes: NotificationMuteStore? = null,
) : ServerUnreadHandler {
    override fun getUnread(request: GetServerUnreadRequest): ServerUnreadSnapshot {
        val decision = callDependency {
            visibility.visibleTextChannels(
                ServerUnreadVisibilityRequest(userId = request.userId, serverId = request.serverId)
            )
        }

        if (decision is ServerUnreadVisibilityDecision.Denied) {
            throw ServerUnreadAccessDeniedException()
        }

        val allowed = decision as ServerUnreadVisibilityDecision.Allowed
        if (allowed.serverId != request.serverId) {
            throw DependencyUnavailableException(
                IllegalStateException("Servers returned a different server identity")
            )
        }

        val unreadChannelIds = callProjection {
            store.findUnread(
                userId = request.userId,
                serverId = request.serverId,
                membershipId = allowed.membershipId,
                visibleTextChannelIds = allowed.textChannelIds,
            )
        }

        return ServerUnreadSnapshot(
            serverId = request.serverId,
            unreadChannelIds = unreadChannelIds.sortedBy(UUID::toString),
            alertState =
                if (request.includeAlertState)
                    callProjection { mutes?.read(request.userId, allowed) }
                else null,
        )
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

    /** Preserves projection lag while scrubbing unexpected local persistence failures. */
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
}
