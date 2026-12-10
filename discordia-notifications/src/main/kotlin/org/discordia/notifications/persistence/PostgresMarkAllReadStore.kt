package org.discordia.notifications.persistence

import java.sql.Types
import java.time.Clock
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.MarkAllReadBatch
import org.discordia.notifications.application.MarkAllReadScope
import org.discordia.notifications.application.MarkAllReadStore
import org.discordia.notifications.application.ProjectionSynchronizationException
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.application.UnreadPublicationStore
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.transaction.annotation.Transactional

/**
 * PostgreSQL boundary for keyset scope traversal and membership-scoped mark-all batches.
 *
 * Each batch keeps the current membership lock ahead of its activity cutoff locks. Read upserts and
 * at most one server/user/membership invalidation commit together; an empty or already-read batch
 * is quiet, while outbox saturation rolls back only this batch and preserves earlier batches.
 */
open class PostgresMarkAllReadStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val clock: Clock = Clock.systemUTC(),
    private val unreadPublications: UnreadPublicationStore? = null,
) : MarkAllReadStore {
    /** Reads one bounded active-scope page without holding locks during provider I/O. */
    @Transactional(readOnly = true)
    override fun findActiveScopes(
        userId: UUID,
        afterServerId: UUID?,
        limit: Int,
    ): List<MarkAllReadScope> {
        require(limit in 1..MAX_SCOPE_PAGE_SIZE) {
            "scope page size must be between 1 and $MAX_SCOPE_PAGE_SIZE"
        }

        val parameters = MapSqlParameterSource().addValue("userId", userId).addValue("limit", limit)
        val query =
            if (afterServerId == null) {
                FIRST_SCOPE_PAGE_SQL
            } else {
                parameters.addValue("afterServerId", afterServerId)
                NEXT_SCOPE_PAGE_SQL
            }

        return jdbc.query(query, parameters) { result, _ ->
            MarkAllReadScope(
                serverId = result.getObject("server_id", UUID::class.java),
                membershipId = result.getObject("membership_id", UUID::class.java),
            )
        }
    }

    /** Captures and advances one batch in a transaction that serializes membership departure. */
    @Transactional
    override fun advance(batch: MarkAllReadBatch) {
        if (jdbc.lockServerAndCheckDeleted(batch.serverId)) {
            throw ProjectionSynchronizationException()
        }
        val scopeParameters =
            MapSqlParameterSource()
                .addValue("userId", batch.userId)
                .addValue("serverId", batch.serverId)

        val scopes =
            jdbc.query(ACTIVE_SCOPE_LOCK_SQL, scopeParameters) { result, _ ->
                ScopeState(
                    membershipId = result.getObject("membership_id", UUID::class.java),
                    serverId = result.getObject("server_id", UUID::class.java),
                    userId = result.getObject("user_id", UUID::class.java),
                )
            }

        // Servers' access version is server-wide, while this scope records the last event applied
        // to one member, so an unrelated membership change must not block this batch. Lock active
        // scopes for the user and server, then require exactly the requested membership incarnation
        // to keep departure and rejoin fenced while read progress is advanced.
        val scope = scopes.singleOrNull()
        if (
            scope == null ||
                scope.membershipId != batch.membershipId ||
                scope.serverId != batch.serverId ||
                scope.userId != batch.userId
        ) {
            throw ProjectionSynchronizationException()
        }

        val activityParameters =
            MapSqlParameterSource()
                .addValue("serverId", batch.serverId)
                .addValue("channelIds", batch.channelIds)
        val captured =
            jdbc.query(CAPTURE_ACTIVITY_SQL, activityParameters) { result, _ ->
                CapturedActivity(
                    channelId = result.getObject("channel_id", UUID::class.java),
                    sequence = result.getLong("latest_message_sequence"),
                )
            }
        if (captured.isEmpty()) return

        val readAt = clock.instant().atOffset(ZoneOffset.UTC)
        var advanced = false
        captured.forEach { activity ->
            val changed =
                jdbc.query(
                    UPSERT_READ_SQL,
                    MapSqlParameterSource()
                        .addValue("membershipId", batch.membershipId)
                        .addValue("channelId", activity.channelId)
                        .addValue("serverId", batch.serverId)
                        .addValue("sequence", activity.sequence)
                        .addValue("readAt", readAt, Types.TIMESTAMP_WITH_TIMEZONE),
                ) { result, _ ->
                    result.getLong("read_sequence")
                }
            if (changed.isNotEmpty()) advanced = true
        }
        if (advanced) {
            unreadPublications?.record(
                UnreadPublicationScope(
                    change = "mark_all_batch",
                    serverId = batch.serverId,
                    recipientUserId = batch.userId,
                    membershipId = batch.membershipId,
                )
            )
        }
    }

    private data class ScopeState(val membershipId: UUID, val serverId: UUID, val userId: UUID)

    private data class CapturedActivity(val channelId: UUID, val sequence: Long)

    private companion object {
        private const val MAX_SCOPE_PAGE_SIZE = 100

        private val FIRST_SCOPE_PAGE_SQL =
            """
            SELECT membership_id, server_id
            FROM membership_read_scopes
            WHERE user_id = :userId
              AND is_active
              AND NOT EXISTS (
                  SELECT 1 FROM server_deletions
                  WHERE server_deletions.server_id = membership_read_scopes.server_id
              )
            ORDER BY server_id
            LIMIT :limit
            """
                .trimIndent()

        private val NEXT_SCOPE_PAGE_SQL =
            """
            SELECT membership_id, server_id
            FROM membership_read_scopes
            WHERE user_id = :userId
              AND is_active
              AND server_id > :afterServerId
              AND NOT EXISTS (
                  SELECT 1 FROM server_deletions
                  WHERE server_deletions.server_id = membership_read_scopes.server_id
              )
            ORDER BY server_id
            LIMIT :limit
            """
                .trimIndent()

        /** Locks active identity scopes before activity rows, in membership-event lock order. */
        private val ACTIVE_SCOPE_LOCK_SQL =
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

        /** Locks projected activity rows so later advances happen after this cutoff. */
        private val CAPTURE_ACTIVITY_SQL =
            """
            SELECT channel_id, latest_message_sequence
            FROM channel_activity
            WHERE channel_id IN (:channelIds)
              AND server_id = :serverId
              AND NOT is_deleted
              AND latest_message_sequence > 0
            ORDER BY channel_id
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
    }
}
