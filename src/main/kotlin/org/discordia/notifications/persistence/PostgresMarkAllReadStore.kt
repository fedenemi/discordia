package org.discordia.notifications.persistence

import java.sql.Types
import java.time.Clock
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.MarkAllReadBatch
import org.discordia.notifications.application.MarkAllReadScope
import org.discordia.notifications.application.MarkAllReadStore
import org.discordia.notifications.application.ProjectionSynchronizationException
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.transaction.annotation.Transactional

/** PostgreSQL boundary for keyset scope traversal and membership-scoped mark-all batches. */
open class PostgresMarkAllReadStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val clock: Clock = Clock.systemUTC(),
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
                accessVersion = result.getLong("access_version"),
            )
        }
    }

    /** Captures and advances one batch in a transaction that serializes membership departure. */
    @Transactional
    override fun advance(batch: MarkAllReadBatch) {
        val scopeParameters =
            MapSqlParameterSource()
                .addValue("userId", batch.userId)
                .addValue("serverId", batch.serverId)
                .addValue("membershipId", batch.membershipId)
                .addValue("accessVersion", batch.accessVersion)

        val scope =
            jdbc
                .query(ACTIVE_SCOPE_LOCK_SQL, scopeParameters) { result, _ ->
                    ScopeState(
                        membershipId = result.getObject("membership_id", UUID::class.java),
                        serverId = result.getObject("server_id", UUID::class.java),
                        userId = result.getObject("user_id", UUID::class.java),
                        accessVersion = result.getLong("access_version"),
                    )
                }
                .singleOrNull()

        if (
            scope == null ||
                scope.membershipId != batch.membershipId ||
                scope.serverId != batch.serverId ||
                scope.userId != batch.userId ||
                scope.accessVersion != batch.accessVersion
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
        captured.forEach { activity ->
            jdbc.update(
                UPSERT_READ_SQL,
                MapSqlParameterSource()
                    .addValue("membershipId", batch.membershipId)
                    .addValue("channelId", activity.channelId)
                    .addValue("serverId", batch.serverId)
                    .addValue("sequence", activity.sequence)
                    .addValue("readAt", readAt, Types.TIMESTAMP_WITH_TIMEZONE),
            )
        }
    }

    private data class ScopeState(
        val membershipId: UUID,
        val serverId: UUID,
        val userId: UUID,
        val accessVersion: Long,
    )

    private data class CapturedActivity(val channelId: UUID, val sequence: Long)

    private companion object {
        private const val MAX_SCOPE_PAGE_SIZE = 100

        private val FIRST_SCOPE_PAGE_SQL =
            """
            SELECT membership_id, server_id, access_version
            FROM membership_read_scopes
            WHERE user_id = :userId
              AND is_active
            ORDER BY server_id
            LIMIT :limit
            """
                .trimIndent()

        private val NEXT_SCOPE_PAGE_SQL =
            """
            SELECT membership_id, server_id, access_version
            FROM membership_read_scopes
            WHERE user_id = :userId
              AND is_active
              AND server_id > :afterServerId
            ORDER BY server_id
            LIMIT :limit
            """
                .trimIndent()

        /** Locks the exact active scope before any activity row is locked or read is written. */
        private val ACTIVE_SCOPE_LOCK_SQL =
            """
            SELECT membership_id, server_id, user_id, access_version
            FROM membership_read_scopes
            WHERE membership_id = :membershipId
              AND server_id = :serverId
              AND user_id = :userId
              AND access_version = :accessVersion
              AND is_active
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
            """
                .trimIndent()
    }
}
