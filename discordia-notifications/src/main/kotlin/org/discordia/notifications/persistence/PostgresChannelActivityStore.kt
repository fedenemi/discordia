package org.discordia.notifications.persistence

import java.sql.Types
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.ChannelActivityStore
import org.discordia.notifications.application.ChannelActivityUpdateOutcome
import org.discordia.notifications.application.ChannelServerConflictException
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.application.UnreadPublicationStore
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional

/**
 * PostgreSQL implementation of [ChannelActivityStore].
 *
 * Updates are serialized per channel with a transaction-scoped advisory lock. The high-water mark
 * advances only for a greater sequence belonging to the same server and a nondeleted channel. A
 * successful insert or advance records its metadata-only unread scope before this transaction can
 * commit; a duplicate or fenced event creates no publication revision.
 */
@Repository
@Profile("!migration")
class PostgresChannelActivityStore(
    private val jdbcTemplate: NamedParameterJdbcTemplate,
    private val unreadPublications: UnreadPublicationStore? = null,
) : ChannelActivityStore {
    /**
     * Atomically inserts or advances a channel-activity high-water mark.
     *
     * The application service owns the surrounding transaction. Requiring it here keeps the
     * advisory lock, row classification, and mutation on one connection while avoiding PostgreSQL
     * 18-only `RETURNING WITH (OLD ...)` syntax.
     *
     * @return [ChannelActivityUpdateOutcome.INSERTED], [ChannelActivityUpdateOutcome.ADVANCED], or
     *   [ChannelActivityUpdateOutcome.UNCHANGED].
     * @throws ChannelServerConflictException if the existing channel belongs to another server.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    override fun record(
        serverId: UUID,
        channelId: UUID,
        sequence: Long,
        latestMessageAt: Instant,
    ): ChannelActivityUpdateOutcome {
        val parameters =
            MapSqlParameterSource()
                .addValue("channelId", channelId)
                .addValue("serverId", serverId)
                .addValue("sequence", sequence)
                .addValue(
                    "latestMessageAt",
                    latestMessageAt.atOffset(ZoneOffset.UTC),
                    Types.TIMESTAMP_WITH_TIMEZONE,
                )

        if (jdbcTemplate.lockServerAndCheckDeleted(serverId)) {
            return ChannelActivityUpdateOutcome.UNCHANGED
        }
        acquireChannelLock(parameters)
        val current = findCurrent(parameters)
        if (current == null) {
            check(jdbcTemplate.update(INSERT_SQL, parameters) == 1) {
                "Channel activity insert did not create one row"
            }
            recordPublication(serverId, channelId)
            return ChannelActivityUpdateOutcome.INSERTED
        }

        if (current.serverId != serverId) {
            throw ChannelServerConflictException("Channel $channelId belongs to another server")
        }
        if (current.isDeleted || sequence <= current.sequence) {
            return ChannelActivityUpdateOutcome.UNCHANGED
        }

        check(jdbcTemplate.update(ADVANCE_SQL, parameters) == 1) {
            "Locked channel activity row did not advance"
        }
        recordPublication(serverId, channelId)
        return ChannelActivityUpdateOutcome.ADVANCED
    }

    /** Joins the scope row to the activity transaction so rollback cannot leave a false signal. */
    private fun recordPublication(serverId: UUID, channelId: UUID) {
        unreadPublications?.record(
            UnreadPublicationScope(
                change = "channel_activity",
                serverId = serverId,
                channelId = channelId,
            )
        )
    }

    private fun acquireChannelLock(parameters: MapSqlParameterSource) {
        jdbcTemplate.query(LOCK_SQL, parameters) { _, _ -> Unit }.single()
    }

    private fun findCurrent(parameters: MapSqlParameterSource): CurrentActivity? =
        jdbcTemplate
            .query(CURRENT_ACTIVITY_SQL, parameters) { result, _ ->
                CurrentActivity(
                    serverId = result.getObject("server_id", UUID::class.java),
                    sequence = result.getLong("latest_message_sequence"),
                    isDeleted = result.getBoolean("is_deleted"),
                )
            }
            .singleOrNull()

    private data class CurrentActivity(
        val serverId: UUID,
        val sequence: Long,
        val isDeleted: Boolean,
    )

    private companion object {
        /** Serializes all activity mutations for one channel within the caller's transaction. */
        private val LOCK_SQL =
            """
            SELECT pg_advisory_xact_lock(hashtextextended(CAST(:channelId AS text), 0))
            """
                .trimIndent()

        /** Reads the latest state after the advisory lock has made concurrent inserts visible. */
        private val CURRENT_ACTIVITY_SQL =
            """
            SELECT server_id, latest_message_sequence, is_deleted
            FROM channel_activity
            WHERE channel_id = :channelId
            FOR UPDATE
            """
                .trimIndent()

        private val INSERT_SQL =
            """
            INSERT INTO channel_activity(
                channel_id,
                server_id,
                latest_message_sequence,
                latest_message_at,
                is_deleted
            ) VALUES (:channelId, :serverId, :sequence, :latestMessageAt, false)
            """
                .trimIndent()

        private val ADVANCE_SQL =
            """
            UPDATE channel_activity
            SET latest_message_sequence = :sequence,
                latest_message_at = :latestMessageAt
            WHERE channel_id = :channelId
              AND server_id = :serverId
              AND NOT is_deleted
              AND :sequence > latest_message_sequence
            """
                .trimIndent()
    }
}
