package org.discordia.notifications.persistence

import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.UUID
import org.discordia.notifications.application.PendingServerDeletion
import org.discordia.notifications.application.ServerDeletionAcknowledgement
import org.discordia.notifications.application.ServerDeletionConflictException
import org.discordia.notifications.application.ServerDeletionStore
import org.discordia.notifications.contract.ServerDeletedEvent
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Transactional

/** PostgreSQL boundary for durable server fencing, bounded projection cleanup, and ack state. */
@Repository
@Profile("!migration")
open class PostgresServerDeletionStore(private val jdbc: NamedParameterJdbcTemplate) :
    ServerDeletionStore {

    /** Serializes with every server-scoped writer before making the terminal fence visible. */
    @Transactional
    override fun recordFence(event: ServerDeletedEvent) {
        val payload = event.payload
        val parameters =
            MapSqlParameterSource()
                .addValue("serverId", payload.serverId)
                .addValue("sourceEventId", event.id)
                .addValue("accessVersion", payload.accessVersion)
                .addValue("requestedByUserId", payload.requestedByUserId)
                .addValue(
                    "requestedAt",
                    payload.requestedAt.truncatedTo(ChronoUnit.MICROS).atOffset(ZoneOffset.UTC),
                )
                .addValue("ackEventId", UUID.randomUUID())

        acquireServerLock(parameters)
        if (jdbc.query(INSERT_FENCE_SQL, parameters) { _, _ -> Unit }.isNotEmpty()) return

        val stored =
            jdbc.query(FIND_CONFLICT_SQL, parameters) { result, _ ->
                StoredFence(
                    serverId = result.getObject("server_id", UUID::class.java),
                    sourceEventId = result.getObject("source_event_id", UUID::class.java),
                    accessVersion = result.getLong("access_version"),
                    requestedByUserId = result.getObject("requested_by_user_id", UUID::class.java),
                    requestedAt =
                        result.getObject("requested_at", OffsetDateTime::class.java).toInstant(),
                )
            }
        val expectedRequestedAt = payload.requestedAt.truncatedTo(ChronoUnit.MICROS)
        if (
            stored.size == 1 &&
                stored.single() ==
                    StoredFence(
                        payload.serverId,
                        event.id,
                        payload.accessVersion,
                        payload.requestedByUserId,
                        expectedRequestedAt,
                    )
        ) {
            return
        }
        throw ServerDeletionConflictException(
            "Server or deletion event is already owned by another terminal fence"
        )
    }

    /** Reads bounded durable work without claiming it; cleanup rechecks under the server lock. */
    @Transactional(readOnly = true)
    override fun findPendingDeletions(
        after: PendingServerDeletion?,
        limit: Int,
    ): List<PendingServerDeletion> {
        require(limit in 1..MAX_PAGE_SIZE) { "pending deletion limit is outside its bound" }
        val parameters = MapSqlParameterSource("limit", limit)
        val query =
            if (after == null) {
                FIRST_PENDING_SQL
            } else {
                parameters
                    .addValue("afterServerId", after.serverId)
                    .addValue("afterRequestedAt", after.requestedAt.atOffset(ZoneOffset.UTC))
                NEXT_PENDING_SQL
            }
        return jdbc.query(query, parameters) { result, _ ->
            PendingServerDeletion(
                serverId = result.getObject("server_id", UUID::class.java),
                requestedAt =
                    result.getObject("requested_at", OffsetDateTime::class.java).toInstant(),
            )
        }
    }

    /** Deletes one bounded FK-safe batch and completes only after every owned row is absent. */
    @Transactional
    override fun cleanDeletedServer(serverId: UUID) {
        val parameters =
            MapSqlParameterSource().addValue("serverId", serverId).addValue("limit", ROWS_PER_STEP)
        acquireServerLock(parameters)
        val cleaning =
            jdbc
                .query(IS_CLEANING_SQL, parameters) { result, _ -> result.getBoolean("cleaning") }
                .singleOrNull() == true
        if (!cleaning) return

        jdbc.update(DELETE_PUSH_DELIVERIES_SQL, parameters)
        if (rowsRemain("push_deliveries", parameters)) return

        jdbc.update(DELETE_HISTORY_SQL, parameters)
        if (rowsRemain("notification_history", parameters)) return

        jdbc.update(DELETE_MENTIONS_SQL, parameters)
        if (rowsRemain("channel_mentions", parameters)) return

        jdbc.update(DELETE_READS_SQL, parameters)
        if (rowsRemain("channel_reads", parameters)) return

        jdbc.update(DELETE_CHANNEL_ACKS_SQL, parameters)
        if (rowsRemain("channel_deletion_acks", parameters)) return

        jdbc.update(DELETE_ACTIVITY_SQL, parameters)
        if (rowsRemain("channel_activity", parameters)) return

        jdbc.update(
            """DELETE FROM notification_preferences WHERE ctid IN (
            SELECT ctid FROM notification_preferences WHERE server_id=:serverId LIMIT :limit)""",
            parameters,
        )
        if (rowsRemain("notification_preferences", parameters)) return

        jdbc.update(DELETE_MEMBERSHIPS_SQL, parameters)
        if (rowsRemain("membership_read_scopes", parameters)) return

        jdbc.update(DELETE_UNREAD_OUTBOX_SQL, parameters)
        if (rowsRemain("unread_publication_outbox", parameters)) return

        check(jdbc.update(MARK_CLEANUP_COMPLETE_SQL, parameters) == 1) {
            "Locked server deletion changed before cleanup completion"
        }
    }

    /** Loads a stable bounded outbox snapshot; broker I/O happens after this transaction closes. */
    @Transactional(readOnly = true)
    override fun findPendingAcknowledgements(limit: Int): List<ServerDeletionAcknowledgement> {
        require(limit in 1..MAX_PAGE_SIZE) { "pending acknowledgement limit is outside its bound" }
        return jdbc.query(PENDING_ACKNOWLEDGEMENTS_SQL, MapSqlParameterSource("limit", limit)) {
            result,
            _ ->
            ServerDeletionAcknowledgement(
                eventId = result.getObject("ack_event_id", UUID::class.java),
                sourceEventId = result.getObject("source_event_id", UUID::class.java),
                serverId = result.getObject("server_id", UUID::class.java),
                completedAt =
                    result.getObject("completed_at", OffsetDateTime::class.java).toInstant(),
            )
        }
    }

    @Transactional
    override fun notePendingAttempt(eventId: UUID) {
        jdbc.update(NOTE_PENDING_ATTEMPT_SQL, MapSqlParameterSource("eventId", eventId))
    }

    @Transactional
    override fun markPublished(eventId: UUID) {
        jdbc.update(MARK_PUBLISHED_SQL, MapSqlParameterSource("eventId", eventId))
    }

    private fun acquireServerLock(parameters: MapSqlParameterSource) {
        jdbc.query(SERVER_LOCK_SQL, parameters) { _, _ -> Unit }.single()
    }

    private fun rowsRemain(table: String, parameters: MapSqlParameterSource): Boolean =
        jdbc.queryForObject(
            "SELECT EXISTS (SELECT 1 FROM $table WHERE server_id = :serverId)",
            parameters,
            Boolean::class.java,
        ) ?: error("Server cleanup existence query returned no result")

    private data class StoredFence(
        val serverId: UUID,
        val sourceEventId: UUID,
        val accessVersion: Long,
        val requestedByUserId: UUID,
        val requestedAt: Instant,
    )

    private companion object {
        const val MAX_PAGE_SIZE = 100
        const val ROWS_PER_STEP = 100

        private val SERVER_LOCK_SQL =
            "SELECT pg_advisory_xact_lock(hashtextextended(CAST(:serverId AS text), 2))"

        private val INSERT_FENCE_SQL =
            """
            INSERT INTO server_deletions(
                server_id, source_event_id, access_version, requested_by_user_id,
                requested_at, ack_event_id, status, updated_at
            ) VALUES (
                :serverId, :sourceEventId, :accessVersion, :requestedByUserId,
                :requestedAt, :ackEventId, 'cleaning', clock_timestamp()
            )
            ON CONFLICT DO NOTHING
            RETURNING server_id
            """
                .trimIndent()

        private val FIND_CONFLICT_SQL =
            """
            SELECT server_id, source_event_id, access_version, requested_by_user_id, requested_at
            FROM server_deletions
            WHERE server_id = :serverId OR source_event_id = :sourceEventId
            FOR UPDATE
            """
                .trimIndent()

        private val FIRST_PENDING_SQL =
            """
            SELECT server_id, requested_at
            FROM server_deletions
            WHERE status = 'cleaning'
            ORDER BY requested_at, server_id
            LIMIT :limit
            """
                .trimIndent()

        private val NEXT_PENDING_SQL =
            """
            SELECT server_id, requested_at
            FROM server_deletions
            WHERE status = 'cleaning'
              AND (requested_at, server_id) > (:afterRequestedAt, :afterServerId)
            ORDER BY requested_at, server_id
            LIMIT :limit
            """
                .trimIndent()

        private val IS_CLEANING_SQL =
            """
            SELECT status = 'cleaning' AS cleaning
            FROM server_deletions
            WHERE server_id = :serverId
            FOR UPDATE
            """
                .trimIndent()

        private fun boundedDelete(table: String, order: String): String =
            """
            DELETE FROM $table AS target
            WHERE target.ctid IN (
                SELECT candidate.ctid
                FROM $table AS candidate
                WHERE candidate.server_id = :serverId
                ORDER BY $order
                LIMIT :limit
                FOR UPDATE SKIP LOCKED
            )
            """
                .trimIndent()

        private val DELETE_PUSH_DELIVERIES_SQL =
            boundedDelete("push_deliveries", "candidate.installation_id, candidate.message_id")
        private val DELETE_HISTORY_SQL =
            boundedDelete(
                "notification_history",
                "candidate.channel_id, candidate.membership_id, candidate.message_id",
            )
        private val DELETE_MENTIONS_SQL =
            boundedDelete("channel_mentions", "candidate.membership_id, candidate.channel_id")
        private val DELETE_READS_SQL =
            boundedDelete("channel_reads", "candidate.membership_id, candidate.channel_id")
        private val DELETE_CHANNEL_ACKS_SQL =
            boundedDelete("channel_deletion_acks", "candidate.channel_id")
        private val DELETE_ACTIVITY_SQL = boundedDelete("channel_activity", "candidate.channel_id")
        private val DELETE_MEMBERSHIPS_SQL =
            boundedDelete("membership_read_scopes", "candidate.membership_id")
        private val DELETE_UNREAD_OUTBOX_SQL =
            boundedDelete(
                "unread_publication_outbox",
                "candidate.change, candidate.channel_id NULLS FIRST, " +
                    "candidate.recipient_user_id NULLS FIRST, candidate.membership_id NULLS FIRST",
            )

        private val MARK_CLEANUP_COMPLETE_SQL =
            """
            UPDATE server_deletions
            SET status = 'pending',
                completed_at = clock_timestamp(),
                updated_at = clock_timestamp()
            WHERE server_id = :serverId AND status = 'cleaning'
            """
                .trimIndent()

        private val PENDING_ACKNOWLEDGEMENTS_SQL =
            """
            SELECT ack_event_id, source_event_id, server_id, completed_at
            FROM server_deletions
            WHERE status = 'pending'
            ORDER BY updated_at, ack_event_id
            LIMIT :limit
            """
                .trimIndent()

        private val NOTE_PENDING_ATTEMPT_SQL =
            """
            UPDATE server_deletions
            SET updated_at = clock_timestamp()
            WHERE ack_event_id = :eventId AND status = 'pending'
            """
                .trimIndent()

        private val MARK_PUBLISHED_SQL =
            """
            UPDATE server_deletions
            SET status = 'published',
                published_at = clock_timestamp(),
                updated_at = clock_timestamp()
            WHERE ack_event_id = :eventId AND status = 'pending'
            """
                .trimIndent()
    }
}
