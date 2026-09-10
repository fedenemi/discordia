package org.discordia.notifications.persistence

import java.sql.Types
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.ChannelActivityStore
import org.discordia.notifications.application.ChannelActivityUpdateOutcome
import org.discordia.notifications.application.ChannelServerConflictException
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository

/**
 * PostgreSQL implementation of [ChannelActivityStore].
 *
 * Updates are serialized per channel with a transaction-scoped advisory lock. The high-water mark
 * advances only for a greater sequence belonging to the same server and a nondeleted channel.
 */
@Repository
@Profile("!migration")
class PostgresChannelActivityStore(private val jdbcTemplate: NamedParameterJdbcTemplate) :
    ChannelActivityStore {
    /**
     * Atomically inserts or advances a channel-activity high-water mark.
     *
     * @return [ChannelActivityUpdateOutcome.INSERTED], [ChannelActivityUpdateOutcome.ADVANCED], or
     *   [ChannelActivityUpdateOutcome.UNCHANGED].
     * @throws ChannelServerConflictException if the existing channel belongs to another server.
     */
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

        val outcome =
            jdbcTemplate
                .query(UPSERT_SQL, parameters) { result, _ -> result.getString("outcome") }
                .singleOrNull()

        if (outcome == null) {
            val existingServerId =
                jdbcTemplate.queryForObject(CURRENT_SERVER_SQL, parameters) { result, _ ->
                    result.getObject("server_id", UUID::class.java)
                } ?: error("Channel activity row disappeared while classifying delivery")

            if (existingServerId != serverId) {
                throw ChannelServerConflictException("Channel $channelId belongs to another server")
            }
            return ChannelActivityUpdateOutcome.UNCHANGED
        }

        return when (outcome) {
            "inserted" -> ChannelActivityUpdateOutcome.INSERTED
            "advanced" -> ChannelActivityUpdateOutcome.ADVANCED
            else -> error("Unknown channel activity upsert outcome: $outcome")
        }
    }

    private companion object {
        /**
         * Inserts or advances channel activity while serializing concurrent work by channel.
         *
         * Both unique constraints participate in concurrent channel inserts, so the query acquires
         * a transaction-scoped advisory lock before attempting the upsert.
         */
        private val UPSERT_SQL =
            """
            WITH channel_lock AS MATERIALIZED (
                 SELECT pg_advisory_xact_lock(
                     hashtextextended(CAST(:channelId AS text), 0)
                 )
             )
             INSERT INTO channel_activity(
                 channel_id,
                 server_id,
                 latest_message_sequence,
                 latest_message_at,
                 is_deleted
             )
             SELECT
                 :channelId,
                 :serverId,
                 :sequence,
                 :latestMessageAt,
                 false
             FROM channel_lock
             ON CONFLICT (channel_id) DO UPDATE
             SET latest_message_sequence = EXCLUDED.latest_message_sequence,
                 latest_message_at = EXCLUDED.latest_message_at
             WHERE channel_activity.server_id = EXCLUDED.server_id
               AND NOT channel_activity.is_deleted
               AND EXCLUDED.latest_message_sequence > channel_activity.latest_message_sequence
             RETURNING WITH (OLD AS old)
                 CASE
                     WHEN old.channel_id IS NULL THEN 'inserted'
                     ELSE 'advanced'
                 END AS outcome
            """
                .trimIndent()

        /** Locks and reads the current owner when the upsert produced no row. */
        private val CURRENT_SERVER_SQL =
            """
            SELECT server_id
            FROM channel_activity
            WHERE channel_id = :channelId
            FOR UPDATE
            """
                .trimIndent()
    }
}
