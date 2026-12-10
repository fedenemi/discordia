package org.discordia.notifications.persistence

import java.util.UUID
import org.discordia.notifications.application.*
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional

/**
 * Membership-owned preferences and activity snapshots. The server lock serializes writes with
 * departure and terminal deletion. The exact active membership is checked after that lock; channels
 * need not have messages yet, but a known tombstone rejects a late mutation. Queries contain only
 * current visible channels and are bounded in pages. This store never writes reads.
 */
open class PostgresNotificationMuteStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val publications: UnreadPublicationStore,
) : NotificationMuteStore {
    /**
     * Commits a preference and its recipient invalidation atomically under the membership fence. A
     * duplicate does not advance publication; outbox admission failure rolls back the change so
     * another device cannot retain a silently divergent policy after a reported successful write.
     */
    @Transactional
    override fun set(
        userId: UUID,
        access: ServerUnreadVisibilityDecision.Allowed,
        channelId: UUID?,
        muted: Boolean,
    ) {
        val p =
            scope(userId, access)
                .addValue("scopeType", if (channelId == null) "server" else "channel")
                .addValue("scopeId", channelId ?: access.serverId)
        verify(p, access)
        if (channelId != null) verifyChannel(channelId, access.serverId)
        val changed =
            if (muted) {
                jdbc.update(
                    """INSERT INTO notification_mutes(membership_id,server_id,scope_type,scope_id)
                VALUES (:membershipId,:serverId,:scopeType,:scopeId) ON CONFLICT DO NOTHING""",
                    p,
                )
            } else {
                jdbc.update(
                    """DELETE FROM notification_mutes WHERE membership_id=:membershipId
                AND server_id=:serverId AND scope_type=:scopeType AND scope_id=:scopeId""",
                    p,
                )
            }
        if (changed > 0)
            publications.record(
                UnreadPublicationScope(
                    change = "membership",
                    serverId = access.serverId,
                    recipientUserId = userId,
                    membershipId = access.membershipId,
                )
            )
    }

    /**
     * Serializes an override with departures, deletion, mutes and other preference writes. The
     * recipient invalidation shares the transaction; publication admission failure rolls back the
     * override. Conditional updates make exact retries quiet and last committed writes
     * authoritative. A missing channel row is allowed because a new channel may have no messages.
     */
    @Transactional
    override fun setPreference(
        userId: UUID,
        access: ServerUnreadVisibilityDecision.Allowed,
        channelId: UUID?,
        mode: String?,
    ) {
        require(mode == null || mode in setOf("all", "mentions", "none"))
        val p =
            scope(userId, access)
                .addValue("scopeType", if (channelId == null) "server" else "channel")
                .addValue("scopeId", channelId ?: access.serverId)
                .addValue("mode", mode)
        verify(p, access)
        if (channelId != null) verifyChannel(channelId, access.serverId)
        val changed =
            if (mode == null)
                jdbc.update(
                    """DELETE FROM notification_preferences WHERE membership_id=:membershipId
                AND server_id=:serverId AND scope_type=:scopeType AND scope_id=:scopeId""",
                    p,
                )
            else
                jdbc.update(
                    """INSERT INTO notification_preferences(membership_id,server_id,scope_type,scope_id,mode)
                VALUES (:membershipId,:serverId,:scopeType,:scopeId,:mode)
                ON CONFLICT (membership_id,scope_type,scope_id) DO UPDATE SET mode=EXCLUDED.mode
                WHERE notification_preferences.mode IS DISTINCT FROM EXCLUDED.mode""",
                    p,
                )
        if (changed > 0)
            publications.record(
                UnreadPublicationScope(
                    change = "membership",
                    serverId = access.serverId,
                    recipientUserId = userId,
                    membershipId = access.membershipId,
                )
            )
    }

    /** Bounded same-transaction projection; invisible channel overrides never leave the owner. */
    private fun preferences(
        p: MapSqlParameterSource,
        access: ServerUnreadVisibilityDecision.Allowed,
    ): Pair<String, Map<String, String>> {
        val rows =
            jdbc.query(
                """SELECT scope_type,scope_id,mode FROM notification_preferences
            WHERE membership_id=:membershipId AND server_id=:serverId LIMIT 10002""",
                p,
            ) { row, _ ->
                Triple(
                    row.getString("scope_type"),
                    row.getObject("scope_id", UUID::class.java),
                    row.getString("mode"),
                )
            }
        if (rows.size > 10001) throw ProjectionSynchronizationException()
        val visible = access.textChannelIds.toSet()
        return (rows.singleOrNull { it.first == "server" }?.third ?: "all") to
            rows
                .filter { it.first == "channel" && it.second in visible }
                .sortedBy { it.second.toString() }
                .associate { it.second.toString() to it.third }
    }

    /**
     * Captures only currently visible activity and this incarnation's preferences in one local
     * repeatable-read transaction. Zero baselines admit a channel's first message; terminal fences
     * and unavailable projections fail closed instead of enabling highlights from uncertain data.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    override fun read(
        userId: UUID,
        access: ServerUnreadVisibilityDecision.Allowed,
    ): NotificationAlertState {
        if (access.textChannelIds.size > 10000) throw ProjectionSynchronizationException()
        val p = scope(userId, access)
        verify(p, access, false)
        val mutes =
            jdbc.query(
                """SELECT scope_type,scope_id FROM notification_mutes
            WHERE membership_id=:membershipId AND server_id=:serverId LIMIT 10002""",
                p,
            ) { row, _ ->
                row.getString("scope_type") to row.getObject("scope_id", UUID::class.java)
            }
        // A full channel preference set may also have one independent server preference.
        if (mutes.size > 10001) throw ProjectionSynchronizationException()
        val sequences =
            access.textChannelIds
                .chunked(100)
                .flatMap { ids ->
                    jdbc.query(
                        """SELECT channel_id,latest_message_sequence FROM channel_activity
                WHERE server_id=:serverId AND channel_id IN (:ids) AND NOT is_deleted""",
                        MapSqlParameterSource("serverId", access.serverId).addValue("ids", ids),
                    ) { row, _ ->
                        row.getString("channel_id") to
                            row.getLong("latest_message_sequence").toString()
                    }
                }
                .toMap()
        val preferences = preferences(p, access)
        return NotificationAlertState(
            access.membershipId,
            mutes.any { it.first == "server" },
            mutes
                .filter { it.first == "channel" && it.second in access.textChannelIds }
                .map { it.second }
                .sortedBy(UUID::toString),
            access.textChannelIds.associate { it.toString() to "0" } + sequences,
            preferences.first,
            preferences.second,
        )
    }

    private fun scope(userId: UUID, access: ServerUnreadVisibilityDecision.Allowed) =
        MapSqlParameterSource("userId", userId)
            .addValue("serverId", access.serverId)
            .addValue("membershipId", access.membershipId)

    private fun verify(
        p: MapSqlParameterSource,
        access: ServerUnreadVisibilityDecision.Allowed,
        lock: Boolean = true,
    ) {
        if (jdbc.lockServerAndCheckDeleted(access.serverId)) throw ChannelNotFoundException()
        val memberships =
            jdbc.query(
                """SELECT membership_id FROM membership_read_scopes
            WHERE user_id=:userId AND server_id=:serverId AND is_active""" +
                    if (lock) " FOR UPDATE" else "",
                p,
            ) { row, _ ->
                row.getObject("membership_id", UUID::class.java)
            }
        if (memberships != listOf(access.membershipId)) throw ProjectionSynchronizationException()
    }

    private fun verifyChannel(channelId: UUID, serverId: UUID) {
        val p = MapSqlParameterSource("id", channelId)
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended(CAST(:id AS text),0))", p) { _, _
            ->
            Unit
        }
        val allowed =
            jdbc
                .query(
                    "SELECT server_id,is_deleted FROM channel_activity WHERE channel_id=:id",
                    p,
                ) { row, _ ->
                    row.getObject("server_id", UUID::class.java) == serverId &&
                        !row.getBoolean("is_deleted")
                }
                .singleOrNull()
        if (allowed == false) throw ChannelNotFoundException()
    }
}
