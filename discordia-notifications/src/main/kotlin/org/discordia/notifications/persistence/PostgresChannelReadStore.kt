package org.discordia.notifications.persistence

import java.sql.Types
import java.time.Clock
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.ChannelNotFoundException
import org.discordia.notifications.application.ChannelReadAdvanceOutcome
import org.discordia.notifications.application.ChannelReadAdvanceResult
import org.discordia.notifications.application.ChannelReadStore
import org.discordia.notifications.application.ProjectionSynchronizationException
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.application.UnreadPublicationStore
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.transaction.annotation.Transactional

/**
 * PostgreSQL persistence boundary for monotonic per-membership channel reads.
 *
 * The active membership row is locked before the shared channel activity lock. An unread scope is
 * recorded only when the conditional upsert advances the read sequence, in the same transaction;
 * this keeps stale/equal writes quiet and makes outbox capacity backpressure roll back the read.
 */
open class PostgresChannelReadStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val clock: Clock = Clock.systemUTC(),
    private val unreadPublications: UnreadPublicationStore? = null,
) : ChannelReadStore {
    @Transactional
    override fun advance(
        userId: UUID,
        serverId: UUID,
        membershipId: UUID,
        channelId: UUID,
        sequence: Long,
    ): ChannelReadAdvanceResult =
        advanceInternal(userId, serverId, membershipId, channelId, sequence)

    private fun advanceInternal(
        userId: UUID,
        serverId: UUID,
        membershipId: UUID,
        channelId: UUID,
        sequence: Long,
    ): ChannelReadAdvanceResult {
        require(sequence > 0) { "sequence must be positive" }

        val parameters =
            MapSqlParameterSource()
                .addValue("userId", userId)
                .addValue("serverId", serverId)
                .addValue("membershipId", membershipId)
                .addValue("channelId", channelId)
                .addValue("sequence", sequence)
                .addValue(
                    "readAt",
                    clock.instant().atOffset(ZoneOffset.UTC),
                    Types.TIMESTAMP_WITH_TIMEZONE,
                )

        if (jdbc.lockServerAndCheckDeleted(serverId)) {
            throw ChannelNotFoundException()
        }
        val scopes =
            jdbc.query(ACTIVE_SCOPE_SQL, parameters) { result, _ ->
                ScopeState(
                    membershipId = result.getObject("membership_id", UUID::class.java),
                    serverId = result.getObject("server_id", UUID::class.java),
                    userId = result.getObject("user_id", UUID::class.java),
                )
            }

        // Servers' access version is server-wide, while this scope records the last event applied
        // to one member, so an unrelated membership change must not block this write. Keep the
        // active scope row lock and exact user/server/membership check to fence departure or rejoin
        // before taking the channel lock and applying the monotonic read update.
        if (scopes.size != 1) {
            throw ProjectionSynchronizationException()
        }

        val scope = scopes.single()
        if (
            scope.membershipId != membershipId ||
                scope.serverId != serverId ||
                scope.userId != userId
        ) {
            throw ProjectionSynchronizationException()
        }

        // Membership rows are locked before this channel lock, matching activity consumption.
        jdbc.query(CHANNEL_LOCK_SQL, parameters) { _, _ -> Unit }

        val activity =
            jdbc
                .query(ACTIVITY_SQL, parameters) { result, _ ->
                    ActivityState(
                        serverId = result.getObject("server_id", UUID::class.java),
                        deleted = result.getBoolean("is_deleted"),
                    )
                }
                .singleOrNull() ?: throw ProjectionSynchronizationException()

        if (activity.serverId != serverId || activity.deleted) {
            throw ChannelNotFoundException()
        }

        val returned =
            jdbc.query(UPSERT_READ_SQL, parameters) { result, _ -> result.getLong("read_sequence") }
        if (returned.isNotEmpty()) {
            unreadPublications?.record(
                UnreadPublicationScope(
                    change = "channel_read",
                    serverId = serverId,
                    channelId = channelId,
                    recipientUserId = userId,
                    membershipId = membershipId,
                )
            )
            return ChannelReadAdvanceResult(
                outcome = ChannelReadAdvanceOutcome.ADVANCED,
                effectiveReadSequence = returned.single(),
            )
        }

        val effective =
            jdbc
                .query(CURRENT_READ_SQL, parameters) { result, _ ->
                    result.getLong("read_sequence")
                }
                .singleOrNull() ?: throw ProjectionSynchronizationException()
        return ChannelReadAdvanceResult(
            outcome = ChannelReadAdvanceOutcome.UNCHANGED,
            effectiveReadSequence = effective,
        )
    }

    private data class ScopeState(val membershipId: UUID, val serverId: UUID, val userId: UUID)

    private data class ActivityState(val serverId: UUID, val deleted: Boolean)

    private companion object {
        private val ACTIVE_SCOPE_SQL =
            """
            SELECT membership_id, server_id, user_id
            FROM membership_read_scopes
            WHERE server_id = :serverId
              AND user_id = :userId
              AND is_active
            ORDER BY access_version DESC, membership_id
            FOR UPDATE
            """
                .trimIndent()

        /** Uses the same lock key and seed as [PostgresChannelActivityStore]. */
        private val CHANNEL_LOCK_SQL =
            """
            SELECT pg_advisory_xact_lock(
                hashtextextended(CAST(:channelId AS text), 0)
            )
            """
                .trimIndent()

        private val ACTIVITY_SQL =
            """
            SELECT server_id, is_deleted
            FROM channel_activity
            WHERE channel_id = :channelId
            FOR UPDATE
            """
                .trimIndent()

        private val UPSERT_READ_SQL =
            """
            INSERT INTO channel_reads(
                membership_id, channel_id, server_id, read_sequence, read_at
            )
            VALUES (:membershipId, :channelId, :serverId, :sequence, :readAt)
            ON CONFLICT (membership_id, channel_id) DO UPDATE
            SET read_sequence = EXCLUDED.read_sequence,
                read_at = EXCLUDED.read_at
            WHERE EXCLUDED.read_sequence > channel_reads.read_sequence
            RETURNING read_sequence
            """
                .trimIndent()

        private val CURRENT_READ_SQL =
            """
            SELECT read_sequence
            FROM channel_reads
            WHERE membership_id = :membershipId
              AND channel_id = :channelId
              AND server_id = :serverId
            """
                .trimIndent()
    }
}
