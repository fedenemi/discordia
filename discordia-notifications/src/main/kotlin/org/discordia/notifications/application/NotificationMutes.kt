package org.discordia.notifications.application

import java.util.UUID
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

/**
 * Authorized activity high-waters and user preferences; no message content or unread arithmetic.
 */
@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
data class NotificationAlertState(
    val membershipId: UUID,
    val serverMuted: Boolean,
    val mutedChannelIds: List<UUID>,
    val channelSequences: Map<String, String>,
    val serverPreference: String = "all",
    val channelPreferences: Map<String, String> = emptyMap(),
)

/** Owning persistence boundary; current Servers visibility must precede every call. */
interface NotificationMuteStore {
    fun read(userId: UUID, access: ServerUnreadVisibilityDecision.Allowed): NotificationAlertState

    fun setPreference(
        userId: UUID,
        access: ServerUnreadVisibilityDecision.Allowed,
        channelId: UUID?,
        mode: String?,
    )

    fun set(
        userId: UUID,
        access: ServerUnreadVisibilityDecision.Allowed,
        channelId: UUID?,
        muted: Boolean,
    )
}

/**
 * Own notification muting without changing message or read state. A server mute dominates every
 * channel preference. Membership incarnation scoping retires preferences after leaving/rejoining;
 * current Servers authority and the local membership fence protect every write. Future push
 * delivery must consult this same owning policy rather than a client's cached preference.
 */
class NotificationMutes(
    private val visibility: ServerUnreadVisibilityPort,
    private val store: NotificationMuteStore,
) {
    fun set(
        userId: UUID,
        serverId: UUID,
        channelId: UUID?,
        muted: Boolean,
    ): NotificationAlertState {
        val access = authorize(userId, serverId)
        if (channelId != null && channelId !in access.textChannelIds) {
            throw ServerUnreadAccessDeniedException()
        }
        return try {
            store.set(userId, access, channelId, muted)
            store.read(userId, access)
        } catch (failure: ProjectionSynchronizationException) {
            throw failure
        } catch (failure: ChannelNotFoundException) {
            throw failure
        } catch (failure: RuntimeException) {
            throw DependencyUnavailableException(failure)
        }
    }

    /**
     * Persists an explicit mode or removes its override. Channel overrides precede the server mode;
     * independent hard mutes remain dominant. Current visibility and exact membership fencing are
     * identical to mute writes, and no preference changes read progress.
     */
    fun setPreference(
        userId: UUID,
        serverId: UUID,
        channelId: UUID?,
        mode: String?,
    ): NotificationAlertState {
        require(mode == null || mode in setOf("all", "mentions", "none"))
        val access = authorize(userId, serverId)
        if (channelId != null && channelId !in access.textChannelIds)
            throw ServerUnreadAccessDeniedException()
        return try {
            store.setPreference(userId, access, channelId, mode)
            store.read(userId, access)
        } catch (failure: ProjectionSynchronizationException) {
            throw failure
        } catch (failure: ChannelNotFoundException) {
            throw failure
        } catch (failure: RuntimeException) {
            throw DependencyUnavailableException(failure)
        }
    }

    private fun authorize(userId: UUID, serverId: UUID): ServerUnreadVisibilityDecision.Allowed {
        val decision =
            try {
                visibility.visibleTextChannels(ServerUnreadVisibilityRequest(userId, serverId))
            } catch (failure: RuntimeException) {
                throw DependencyUnavailableException(failure)
            }
        if (decision is ServerUnreadVisibilityDecision.Denied)
            throw ServerUnreadAccessDeniedException()
        val allowed = decision as ServerUnreadVisibilityDecision.Allowed
        if (allowed.serverId != serverId) throw DependencyUnavailableException()
        return allowed
    }
}
