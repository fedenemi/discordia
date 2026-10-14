package org.discordia.notifications.persistence

import java.util.UUID
import org.discordia.notifications.application.ProjectionSynchronizationException
import org.discordia.notifications.application.ServerUnreadStore
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional

/** PostgreSQL read-only boundary for a complete current-membership unread snapshot. */
@Profile("!migration")
open class PostgresServerUnreadStore(private val jdbc: NamedParameterJdbcTemplate) :
    ServerUnreadStore {
    /**
     * Verifies the active membership incarnation and reads unread activity in bounded chunks.
     *
     * Servers visibility has already completed before this repeatable-read transaction starts. The
     * local projection is checked by membership ID, while permission-version differences are
     * intentionally tolerated because Servers' current visibility decision is authoritative.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    override fun findUnread(
        userId: UUID,
        serverId: UUID,
        membershipId: UUID,
        visibleTextChannelIds: List<UUID>,
    ): List<UUID> {
        val parameters =
            MapSqlParameterSource()
                .addValue("userId", userId)
                .addValue("serverId", serverId)
                .addValue("membershipId", membershipId)

        if (jdbc.lockServerAndCheckDeleted(serverId)) {
            throw ProjectionSynchronizationException()
        }
        val activeMembership =
            jdbc
                .query(ACTIVE_SCOPE_SQL, parameters) { result, _ ->
                    result.getObject("membership_id", UUID::class.java)
                }
                .singleOrNull()
        if (activeMembership != membershipId) {
            throw ProjectionSynchronizationException()
        }

        return visibleTextChannelIds.chunked(MAX_CHANNEL_PAGE_SIZE).flatMap { channelIds ->
            if (channelIds.isEmpty()) {
                emptyList()
            } else {
                jdbc.query(
                    UNREAD_CHANNELS_SQL,
                    MapSqlParameterSource()
                        .addValue("serverId", serverId)
                        .addValue("membershipId", membershipId)
                        .addValue("channelIds", channelIds),
                ) { result, _ ->
                    result.getObject("channel_id", UUID::class.java)
                }
            }
        }
    }

    private companion object {
        private const val MAX_CHANNEL_PAGE_SIZE = 100

        private val ACTIVE_SCOPE_SQL =
            """
            SELECT membership_id
            FROM membership_read_scopes
            WHERE membership_id = :membershipId
              AND server_id = :serverId
              AND user_id = :userId
              AND is_active
            """
                .trimIndent()

        private val UNREAD_CHANNELS_SQL =
            """
            SELECT activity.channel_id
            FROM channel_activity AS activity
            LEFT JOIN channel_reads AS reads
              ON reads.membership_id = :membershipId
             AND reads.channel_id = activity.channel_id
             AND reads.server_id = activity.server_id
            WHERE activity.channel_id IN (:channelIds)
              AND activity.server_id = :serverId
              AND NOT activity.is_deleted
              AND activity.latest_message_sequence > COALESCE(reads.read_sequence, 0)
            ORDER BY activity.channel_id
            """
                .trimIndent()
    }
}
