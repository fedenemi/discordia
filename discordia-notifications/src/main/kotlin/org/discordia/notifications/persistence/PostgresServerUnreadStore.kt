package org.discordia.notifications.persistence

import java.util.UUID
import org.discordia.notifications.application.LocalUnreadSnapshot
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
        includeMentions: Boolean,
    ): LocalUnreadSnapshot {
        val parameters =
            MapSqlParameterSource()
                .addValue("userId", userId)
                .addValue("serverId", serverId)
                .addValue("membershipId", membershipId)

        if (jdbc.lockServerAndCheckDeleted(serverId)) {
            throw ProjectionSynchronizationException()
        }
        verifyMembership(parameters, membershipId)
        val channels =
            visibleTextChannelIds.chunked(MAX_CHANNEL_PAGE_SIZE).flatMap { channelIds ->
                jdbc.query(
                    UNREAD_CHANNELS_SQL,
                    MapSqlParameterSource()
                        .addValue("serverId", serverId)
                        .addValue("membershipId", membershipId)
                        .addValue("channelIds", channelIds)
                        .addValue("includeMentions", includeMentions),
                ) { row, _ ->
                    row.getObject("channel_id", UUID::class.java) to
                        row.getString("mention_sequence")
                }
            }
        return LocalUnreadSnapshot(
            channels.map { it.first },
            channels
                .mapNotNull { (channel, sequence) -> sequence?.let { channel.toString() to it } }
                .toMap()
                .toSortedMap(),
        )
    }

    /**
     * Current Servers authority must match one active local incarnation, even for an empty page.
     */
    private fun verifyMembership(parameters: MapSqlParameterSource, membershipId: UUID) {
        val active =
            jdbc
                .query(ACTIVE_SCOPE_SQL, parameters) { row, _ ->
                    row.getObject("membership_id", UUID::class.java)
                }
                .singleOrNull()
        if (active != membershipId) throw ProjectionSynchronizationException()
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
            SELECT activity.channel_id, mention.mention_sequence
            FROM channel_activity AS activity
            LEFT JOIN channel_reads AS reads
              ON reads.membership_id = :membershipId
             AND reads.channel_id = activity.channel_id
             AND reads.server_id = activity.server_id
            LEFT JOIN channel_mentions AS mention
              ON :includeMentions AND mention.membership_id = :membershipId
             AND mention.channel_id = activity.channel_id AND mention.server_id = activity.server_id
             AND mention.mention_sequence > COALESCE(reads.read_sequence, 0)
            WHERE activity.channel_id IN (:channelIds)
              AND activity.server_id = :serverId
              AND NOT activity.is_deleted
              AND activity.latest_message_sequence > COALESCE(reads.read_sequence, 0)
            ORDER BY activity.channel_id
            """
                .trimIndent()
    }
}
