package org.discordia.notifications.application

import java.util.UUID

/** Trusted identity and server supplied to the unread snapshot workflow. */
data class GetServerUnreadRequest(
    val userId: UUID,
    val serverId: UUID,
    val includeAlertState: Boolean = false,
    val includeMentions: Boolean = false,
)

/** Sorted unread channel IDs owned by one server snapshot. */
data class ServerUnreadSnapshot(
    val serverId: UUID,
    val unreadChannelIds: List<UUID>,
    val alertState: NotificationAlertState? = null,
    val mentionState: MentionState? = null,
) {
    val hasUnread: Boolean
        get() = unreadChannelIds.isNotEmpty()
}

/** Pending authorized mention high-waters; mute policy never removes these badges. */
@tools.jackson.databind.annotation.JsonNaming(
    tools.jackson.databind.PropertyNamingStrategies.SnakeCaseStrategy::class
)
data class MentionState(val membershipId: UUID, val channelSequences: Map<String, String>)

/** Activity and mention state captured from one local repeatable-read snapshot. */
data class LocalUnreadSnapshot(
    val unreadChannelIds: List<UUID>,
    val mentionSequences: Map<String, String> = emptyMap(),
)

/**
 * Current visibility request. An optional process-local monotonic deadline lets history share one
 * finite budget across represented servers; it is never serialized or interpreted as UTC time.
 * Ordinary unread requests keep the adapter's existing configured per-server deadline.
 */
data class ServerUnreadVisibilityRequest(
    val userId: UUID,
    val serverId: UUID,
    val deadlineNanos: Long? = null,
)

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
interface ServerUnreadStore {
    fun findUnread(
        userId: UUID,
        serverId: UUID,
        membershipId: UUID,
        visibleTextChannelIds: List<UUID>,
        includeMentions: Boolean = false,
    ): LocalUnreadSnapshot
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
        val allowed = authorize(request)

        val local = callProjection {
            store.findUnread(
                userId = request.userId,
                serverId = request.serverId,
                membershipId = allowed.membershipId,
                visibleTextChannelIds = allowed.textChannelIds,
                includeMentions = request.includeMentions,
            )
        }

        return ServerUnreadSnapshot(
            serverId = request.serverId,
            unreadChannelIds = local.unreadChannelIds.sortedBy(UUID::toString),
            mentionState =
                if (request.includeMentions)
                    MentionState(allowed.membershipId, local.mentionSequences)
                else null,
            alertState =
                if (request.includeAlertState)
                    callProjection { mutes?.read(request.userId, allowed) }
                else null,
        )
    }

    /**
     * Fail closed unless the complete current Servers decision belongs to this requested server.
     */
    private fun authorize(request: GetServerUnreadRequest): ServerUnreadVisibilityDecision.Allowed {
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

        return allowed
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
