package org.discordia.notifications.persistence

import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.UUID
import org.discordia.notifications.application.ChannelDeletionAcknowledgement
import org.discordia.notifications.application.ChannelDeletionConflictException
import org.discordia.notifications.application.ChannelDeletionStore
import org.discordia.notifications.application.PendingChannelDeletion
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.application.UnreadPublicationStore
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Transactional

/**
 * PostgreSQL boundary for tombstoning channels, deleting reads, and persisting deletion metadata.
 * The first committed fence records one channel-scoped unread invalidation under the same channel
 * lock; exact replays and later cleanup do not emit another revision.
 */
@Repository
@Profile("!migration")
open class PostgresChannelDeletionStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val unreadPublications: UnreadPublicationStore? = null,
) : ChannelDeletionStore {

    /**
     * Serializes against message and read activity, then inserts or terminally marks one channel.
     * The source event ID and requested timestamp distinguish a replay from a conflicting delete;
     * the existing schema has no access-version column, so the validated version is not retained. A
     * newly applied fence and its unread scope share this transaction, so saturation preserves the
     * input delivery for retry instead of leaving a fence without its invalidation metadata.
     */
    @Transactional
    override fun recordFence(eventId: UUID, serverId: UUID, channelId: UUID, requestedAt: Instant) {
        val normalizedRequestedAt = requestedAt.truncatedTo(ChronoUnit.MICROS)
        val parameters =
            MapSqlParameterSource()
                .addValue("eventId", eventId)
                .addValue("serverId", serverId)
                .addValue("channelId", channelId)
                .addValue(
                    "requestedAt",
                    normalizedRequestedAt.atOffset(ZoneOffset.UTC),
                    java.sql.Types.TIMESTAMP_WITH_TIMEZONE,
                )

        if (jdbc.lockServerAndCheckDeleted(serverId)) return
        if (applyFence(parameters)) {
            unreadPublications?.record(
                UnreadPublicationScope(
                    change = "channel_fenced",
                    serverId = serverId,
                    channelId = channelId,
                )
            )
            return
        }

        val existing =
            jdbc
                .query(FENCE_STATE_SQL, parameters) { result, _ ->
                    FenceState(
                        serverId = result.getObject("server_id", UUID::class.java),
                        deleted = result.getBoolean("is_deleted"),
                        deletedAt =
                            result.getObject("deleted_at", OffsetDateTime::class.java)?.toInstant(),
                        deletionEventId = result.getObject("deletion_event_id", UUID::class.java),
                    )
                }
                .singleOrNull()
        if (
            existing?.serverId == serverId &&
                existing.deleted &&
                existing.deletedAt == normalizedRequestedAt &&
                existing.deletionEventId == eventId
        ) {
            return
        }
        throw ChannelDeletionConflictException("Channel is owned by another server or delete event")
    }

    /**
     * Applies the channel lock and upsert inside [recordFence]'s transaction. A returned row means
     * this call changed an unfenced channel, so any configured unread scope must be persisted
     * before the transaction commits.
     */
    private fun applyFence(parameters: MapSqlParameterSource): Boolean =
        jdbc
            .query(FENCE_SQL, parameters) { result, _ ->
                result.getObject("channel_id", UUID::class.java)
            }
            .isNotEmpty()

    /** Reads a page without claiming work; each candidate is rechecked when cleaned. */
    @Transactional(readOnly = true)
    override fun findPendingDeletions(
        after: PendingChannelDeletion?,
        limit: Int,
    ): List<PendingChannelDeletion> {
        require(limit in 1..MAX_PENDING_DELETIONS) {
            "pending deletion limit must be between 1 and $MAX_PENDING_DELETIONS"
        }
        val parameters = MapSqlParameterSource("limit", limit)
        val query =
            if (after == null) {
                FIRST_PENDING_DELETIONS_SQL
            } else {
                parameters
                    .addValue("afterChannelId", after.channelId)
                    .addValue("afterDeletedAt", after.deletedAt.atOffset(ZoneOffset.UTC))
                NEXT_PENDING_DELETIONS_SQL
            }
        return jdbc.query(query, parameters) { result, _ ->
            PendingChannelDeletion(
                channelId = result.getObject("channel_id", UUID::class.java),
                deletedAt = result.getObject("deleted_at", OffsetDateTime::class.java).toInstant(),
            )
        }
    }

    /**
     * Locks one selected tombstone, deletes at most [READS_PER_TRANSACTION] rows per projection,
     * and records its acknowledgement only after owned state is absent. A worker may own or finish
     * the selected channel; that case is a safe no-op.
     */
    @Transactional
    override fun cleanDeletedChannel(channelId: UUID) {
        val serverId =
            jdbc
                .query(CHANNEL_SERVER_SQL, MapSqlParameterSource("channelId", channelId)) {
                    result,
                    _ ->
                    result.getObject("server_id", UUID::class.java)
                }
                .singleOrNull() ?: return
        if (jdbc.lockServerAndCheckDeleted(serverId)) return

        val deletion =
            jdbc
                .query(LOCK_DELETION_SQL, MapSqlParameterSource("channelId", channelId)) { result, _
                    ->
                    FencedChannel(
                        channelId = result.getObject("channel_id", UUID::class.java),
                        serverId = result.getObject("server_id", UUID::class.java),
                        eventId = result.getObject("deletion_event_id", UUID::class.java),
                    )
                }
                .singleOrNull() ?: return

        val parameters =
            MapSqlParameterSource()
                .addValue("channelId", deletion.channelId)
                .addValue("serverId", deletion.serverId)
                .addValue("sourceEventId", deletion.eventId)
                .addValue("readLimit", READS_PER_TRANSACTION)
        if (deleteMentionBatch(parameters) == READS_PER_TRANSACTION) return
        if (deleteHistoryBatch(parameters) == READS_PER_TRANSACTION) return
        if (deletePreferenceBatch(parameters) == READS_PER_TRANSACTION) return
        if (deleteMuteBatch(parameters) == READS_PER_TRANSACTION) return
        if (deletePushDeliveryBatch(parameters) == READS_PER_TRANSACTION) return
        jdbc.update(DELETE_READS_SQL, parameters)
        val readsRemain =
            jdbc.queryForObject(READS_REMAIN_SQL, parameters, Boolean::class.java)
                ?: error("Channel read existence query returned no result")
        if (readsRemain) return

        completeCleanup(parameters)
    }

    /** Clear activity and create the receipt together inside the caller's fenced transaction. */
    private fun completeCleanup(parameters: MapSqlParameterSource) {
        check(jdbc.update(CLEAR_ACTIVITY_SQL, parameters) == 1) {
            "Locked channel deletion fence changed before cleanup completion"
        }
        val acknowledgementId = UUID.randomUUID()
        check(
            jdbc.update(
                INSERT_ACKNOWLEDGEMENT_SQL,
                parameters.addValue("acknowledgementId", acknowledgementId),
            ) == 1
        ) {
            "Channel deletion acknowledgement already exists without a cleanup fence"
        }
    }

    /** Loads a bounded outbox snapshot; publishing happens after this read transaction closes. */
    @Transactional(readOnly = true)
    override fun findPendingAcknowledgements(limit: Int): List<ChannelDeletionAcknowledgement> {
        require(limit in 1..MAX_PENDING_ACKNOWLEDGEMENTS) {
            "pending acknowledgement limit must be between 1 and $MAX_PENDING_ACKNOWLEDGEMENTS"
        }
        return jdbc.query(PENDING_ACKNOWLEDGEMENTS_SQL, MapSqlParameterSource("limit", limit)) {
            result,
            _ ->
            ChannelDeletionAcknowledgement(
                eventId = result.getObject("event_id", UUID::class.java),
                sourceEventId = result.getObject("source_event_id", UUID::class.java),
                serverId = result.getObject("server_id", UUID::class.java),
                channelId = result.getObject("channel_id", UUID::class.java),
                completedAt =
                    result.getObject("received_at", OffsetDateTime::class.java).toInstant(),
            )
        }
    }

    /** Changes status only after the publisher confirms a routed message. */
    @Transactional
    override fun markPublished(eventId: UUID) {
        jdbc.update(MARK_PUBLISHED_SQL, MapSqlParameterSource("eventId", eventId))
    }

    /** Keeps a failed publication pending while allowing other outbox rows to make progress. */
    @Transactional
    override fun notePendingAttempt(eventId: UUID) {
        jdbc.update(NOTE_PENDING_ATTEMPT_SQL, MapSqlParameterSource("eventId", eventId))
    }

    private data class FenceState(
        val serverId: UUID,
        val deleted: Boolean,
        val deletedAt: Instant?,
        val deletionEventId: UUID?,
    )

    private data class FencedChannel(val channelId: UUID, val serverId: UUID, val eventId: UUID)

    // The caller keeps the terminal channel fence locked during each bounded projection batch.
    /**
     * Content-free history must be absent before its channel FK or completion receipt can retire.
     */
    private fun deleteHistoryBatch(parameters: MapSqlParameterSource): Int =
        jdbc.update(
            """DELETE FROM notification_history WHERE (membership_id,message_id) IN (
        SELECT membership_id,message_id FROM notification_history
        WHERE server_id=:serverId AND channel_id=:channelId
        ORDER BY membership_id,message_id LIMIT :readLimit)""",
            parameters,
        )

    private fun deleteMentionBatch(parameters: MapSqlParameterSource): Int =
        jdbc.update(
            """DELETE FROM channel_mentions WHERE ctid IN (
            SELECT ctid FROM channel_mentions WHERE server_id = :serverId AND channel_id = :channelId
            ORDER BY membership_id LIMIT :readLimit)""",
            parameters,
        )

    /** Purges a bounded owned preference batch before the channel can be acknowledged clean. */
    /**
     * Preferences can exist before activity; the channel fence prevents recreation during cleanup.
     */
    private fun deletePreferenceBatch(parameters: MapSqlParameterSource): Int =
        jdbc.update(
            """DELETE FROM notification_preferences WHERE ctid IN (
            SELECT ctid FROM notification_preferences WHERE server_id=:serverId
            AND scope_type='channel' AND scope_id=:channelId LIMIT :readLimit)""",
            parameters,
        )

    private fun deleteMuteBatch(parameters: MapSqlParameterSource): Int =
        jdbc.update(
            """DELETE FROM notification_mutes WHERE ctid IN (
            SELECT ctid FROM notification_mutes WHERE server_id=:serverId
              AND scope_type='channel' AND scope_id=:channelId LIMIT :readLimit)""",
            parameters,
        )

    /**
     * Pending mention notices reference the channel only by value, so they are purged explicitly;
     * the delivery worker also refuses deleted channels if a row is claimed before this batch.
     */
    private fun deletePushDeliveryBatch(parameters: MapSqlParameterSource): Int =
        jdbc.update(
            """DELETE FROM push_deliveries WHERE (installation_id, message_id) IN (
            SELECT installation_id, message_id FROM push_deliveries
            WHERE kind = 'mention' AND server_id = :serverId AND channel_id = :channelId
            ORDER BY installation_id, message_id LIMIT :readLimit)""",
            parameters,
        )

    private companion object {
        /** Bounds row locks and transaction time when an old channel has many membership reads. */
        const val READS_PER_TRANSACTION = 100

        /** Bounds each keyset page before cleanup transactions begin. */
        const val MAX_PENDING_DELETIONS = 100

        /** Bounds each pending outbox snapshot before individual broker confirms. */
        const val MAX_PENDING_ACKNOWLEDGEMENTS = 100

        private val FENCE_SQL =
            """
            WITH channel_lock AS MATERIALIZED (
                SELECT pg_advisory_xact_lock(hashtextextended(CAST(:channelId AS text), 0))
            ), fenced AS (
                INSERT INTO channel_activity(
                    channel_id, server_id, latest_message_sequence, latest_message_at,
                    is_deleted, deleted_at, deletion_event_id
                )
                SELECT :channelId, :serverId, 0, NULL, true, :requestedAt, :eventId
                FROM channel_lock
                ON CONFLICT (channel_id) DO UPDATE
                SET is_deleted = true,
                    deleted_at = EXCLUDED.deleted_at,
                    deletion_event_id = EXCLUDED.deletion_event_id
                WHERE channel_activity.server_id = EXCLUDED.server_id
                  AND NOT channel_activity.is_deleted
                RETURNING channel_id
            )
            SELECT channel_id FROM fenced
            """
                .trimIndent()

        private val FENCE_STATE_SQL =
            """
            SELECT server_id, is_deleted, deleted_at, deletion_event_id
            FROM channel_activity
            WHERE channel_id = :channelId
            FOR UPDATE
            """
                .trimIndent()

        private val FIRST_PENDING_DELETIONS_SQL =
            """
            SELECT activity.channel_id, activity.deleted_at
            FROM channel_activity AS activity
            WHERE activity.is_deleted
              AND NOT EXISTS (
                  SELECT 1 FROM server_deletions
                  WHERE server_deletions.server_id = activity.server_id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM channel_deletion_acks AS acknowledgement
                  WHERE acknowledgement.channel_id = activity.channel_id
                    AND acknowledgement.server_id = activity.server_id
              )
            ORDER BY activity.deleted_at, activity.channel_id
            LIMIT :limit
            """
                .trimIndent()

        private val NEXT_PENDING_DELETIONS_SQL =
            """
            SELECT activity.channel_id, activity.deleted_at
            FROM channel_activity AS activity
            WHERE activity.is_deleted
              AND (activity.deleted_at, activity.channel_id) >
                  (:afterDeletedAt, :afterChannelId)
              AND NOT EXISTS (
                  SELECT 1 FROM server_deletions
                  WHERE server_deletions.server_id = activity.server_id
              )
              AND NOT EXISTS (
                  SELECT 1
                  FROM channel_deletion_acks AS acknowledgement
                  WHERE acknowledgement.channel_id = activity.channel_id
                    AND acknowledgement.server_id = activity.server_id
              )
            ORDER BY activity.deleted_at, activity.channel_id
            LIMIT :limit
            """
                .trimIndent()

        private val LOCK_DELETION_SQL =
            """
            SELECT activity.channel_id, activity.server_id, activity.deletion_event_id
            FROM channel_activity AS activity
            WHERE activity.channel_id = :channelId
              AND activity.is_deleted
              AND NOT EXISTS (
                  SELECT 1
                  FROM channel_deletion_acks AS acknowledgement
                  WHERE acknowledgement.channel_id = activity.channel_id
                    AND acknowledgement.server_id = activity.server_id
              )
            FOR UPDATE OF activity SKIP LOCKED
            """
                .trimIndent()

        private val CHANNEL_SERVER_SQL =
            "SELECT server_id FROM channel_activity WHERE channel_id = :channelId"

        private val DELETE_READS_SQL =
            """
            DELETE FROM channel_reads AS reads
            WHERE reads.ctid IN (
                SELECT candidate.ctid
                FROM channel_reads AS candidate
                WHERE candidate.channel_id = :channelId
                ORDER BY candidate.membership_id
                LIMIT :readLimit
                FOR UPDATE SKIP LOCKED
            )
            """
                .trimIndent()

        private val READS_REMAIN_SQL =
            """
            SELECT EXISTS (
                SELECT 1 FROM channel_reads WHERE channel_id = :channelId
            )
            """
                .trimIndent()

        private val CLEAR_ACTIVITY_SQL =
            """
            UPDATE channel_activity
            SET latest_message_sequence = 0,
                latest_message_at = NULL
            WHERE channel_id = :channelId
              AND server_id = :serverId
              AND is_deleted
              AND deletion_event_id = :sourceEventId
            """
                .trimIndent()

        private val INSERT_ACKNOWLEDGEMENT_SQL =
            """
            INSERT INTO channel_deletion_acks(
                event_id, channel_id, server_id, publication_status, received_at, updated_at
            )
            VALUES (
                :acknowledgementId, :channelId, :serverId, 'pending',
                clock_timestamp(), clock_timestamp()
            )
            ON CONFLICT (channel_id, server_id) DO NOTHING
            """
                .trimIndent()

        private val PENDING_ACKNOWLEDGEMENTS_SQL =
            """
            SELECT acknowledgement.event_id, activity.deletion_event_id AS source_event_id,
                   acknowledgement.server_id, acknowledgement.channel_id,
                   acknowledgement.received_at
            FROM channel_deletion_acks AS acknowledgement
            JOIN channel_activity AS activity
              ON activity.channel_id = acknowledgement.channel_id
             AND activity.server_id = acknowledgement.server_id
            WHERE acknowledgement.publication_status = 'pending'
            ORDER BY acknowledgement.updated_at, acknowledgement.event_id
            LIMIT :limit
            """
                .trimIndent()

        private val MARK_PUBLISHED_SQL =
            """
            UPDATE channel_deletion_acks
            SET publication_status = 'published',
                published_at = clock_timestamp(),
                updated_at = clock_timestamp()
            WHERE event_id = :eventId
              AND publication_status = 'pending'
            """
                .trimIndent()

        private val NOTE_PENDING_ATTEMPT_SQL =
            """
            UPDATE channel_deletion_acks
            SET updated_at = clock_timestamp()
            WHERE event_id = :eventId
              AND publication_status = 'pending'
            """
                .trimIndent()
    }
}
