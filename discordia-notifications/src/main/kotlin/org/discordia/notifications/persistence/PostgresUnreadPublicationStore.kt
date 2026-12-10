package org.discordia.notifications.persistence

import java.sql.Connection
import java.sql.Types
import java.time.OffsetDateTime
import java.util.UUID
import javax.sql.DataSource
import org.discordia.notifications.application.PendingUnreadPublication
import org.discordia.notifications.application.UnreadCheckpointSnapshot
import org.discordia.notifications.application.UnreadPublicationCapacityException
import org.discordia.notifications.application.UnreadPublicationOwnership
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.application.UnreadPublicationWake
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Transactional

/**
 * Transactional coalescing outbox and publisher-owner boundary for unread invalidations.
 *
 * Each row describes one logical scope, not a message or a read value. Writer calls join the
 * authoritative transaction, while publisher confirmations and retries use short independent
 * transactions. A transaction-scoped admission lock makes the 100,000-pending-scope limit atomic;
 * the reserved session connection separately elects one serial publisher and is explicitly released
 * at shutdown. A broker confirm can still precede a crash before the database update, so
 * publication IDs remain stable until that exact revision is confirmed.
 */
@Repository
@Profile("!migration")
open class PostgresUnreadPublicationStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val wake: UnreadPublicationWake = UnreadPublicationWake(),
) : UnreadPublicationStore {

    /** Records or coalesces a scope without separating its invalidation from the writer commit. */
    @Transactional
    override fun record(scope: UnreadPublicationScope): PendingUnreadPublication {
        validateScope(scope)
        val parameters = parameters(scope)

        // Every writer takes admission after its existing membership/channel locks. No path takes
        // those locks while holding admission, so concurrent capacity checks cannot oversubscribe.
        jdbc.query(ADMISSION_LOCK_SQL, MapSqlParameterSource()) { _, _ -> Unit }.single()
        val alreadyPending =
            jdbc
                .query(EXISTING_PENDING_SQL, parameters) { result, _ ->
                    result.getBoolean("pending")
                }
                .singleOrNull() == true
        if (!alreadyPending) {
            val pending =
                jdbc.queryForObject(PENDING_COUNT_SQL, MapSqlParameterSource(), Long::class.java)
                    ?: 0
            if (pending >= MAX_PENDING_SCOPES) {
                throw UnreadPublicationCapacityException("Unread publication capacity is full")
            }
        }

        val recorded =
            jdbc.query(RECORD_SQL, parameters) { result, _ -> result.toPublication() }.single()
        // The publisher is told only once this writer commits; a rollback announces nothing.
        wake.signalAfterCommit()
        return recorded
    }

    /**
     * Returns a stable, bounded view of all unresolved revisions, including rows awaiting retry.
     */
    @Transactional(readOnly = true)
    override fun findPending(limit: Int): List<PendingUnreadPublication> {
        requirePageSize(limit)
        return jdbc.query(PENDING_SQL, MapSqlParameterSource("limit", limit)) { result, _ ->
            result.toPublication()
        }
    }

    /** Selects due work without letting one failed scope be retried repeatedly in one pass. */
    @Transactional(readOnly = true)
    override fun findDuePending(limit: Int): List<PendingUnreadPublication> {
        requirePageSize(limit)
        return jdbc.query(DUE_PENDING_SQL, MapSqlParameterSource("limit", limit)) { result, _ ->
            result.toPublication()
        }
    }

    /** Confirms only the exact current epoch, revision, and UUID captured before broker I/O. */
    @Transactional
    override fun markPublished(publication: PendingUnreadPublication) {
        jdbc.update(MARK_PUBLISHED_SQL, publicationParameters(publication))
    }

    /** Persists broker backoff in PostgreSQL time while keeping the same revision identity. */
    @Transactional
    override fun noteRetry(
        publication: PendingUnreadPublication,
        permanentSerializationFailure: Boolean,
    ) {
        jdbc.update(
            NOTE_RETRY_SQL,
            publicationParameters(publication)
                .addValue("permanentFailure", permanentSerializationFailure),
        )
    }

    /** Reads caught-up state, oldest pending age, and poison candidates from one MVCC snapshot. */
    @Transactional(readOnly = true)
    override fun checkpointSnapshot(poisonLimit: Int): UnreadCheckpointSnapshot {
        requirePageSize(poisonLimit)
        var occurredAt: java.time.Instant? = null
        var caughtUp = true
        var oldestPendingMs = 0L
        val poison = mutableListOf<PendingUnreadPublication>()
        jdbc.query(CHECKPOINT_SNAPSHOT_SQL, MapSqlParameterSource("limit", poisonLimit)) { result ->
            occurredAt = result.getObject("checked_at", OffsetDateTime::class.java).toInstant()
            caughtUp = result.getBoolean("caught_up")
            oldestPendingMs = result.getLong("oldest_pending_ms")
            if (result.getString("change") != null) poison.add(result.toPublication())
        }
        return UnreadCheckpointSnapshot(
            occurredAt = checkNotNull(occurredAt),
            caughtUp = caughtUp,
            oldestPendingMs = oldestPendingMs,
            poisonPublications = poison,
        )
    }

    /**
     * Records poison coverage only after the caller has received a confirm for this false
     * checkpoint. Guards prevent a row that advanced while the checkpoint was in flight from being
     * terminally covered under an older revision.
     */
    @Transactional
    override fun markDeadLettered(
        publications: List<PendingUnreadPublication>,
        checkpointSeq: Long,
    ) {
        require(checkpointSeq > 0) { "Checkpoint sequence must be positive" }
        publications.forEach { publication ->
            jdbc.update(
                MARK_DEAD_LETTERED_SQL,
                publicationParameters(publication).addValue("checkpointSeq", checkpointSeq),
            )
        }
    }

    /** Deletes only resolved metadata for retired scopes after its 24-hour replay window. */
    @Transactional
    override fun purgeRetired(limit: Int): Int {
        requirePageSize(limit)
        return jdbc.update(DELETE_RETIRED_SQL, MapSqlParameterSource("limit", limit))
    }

    /** Holds a session advisory lock on a reserved connection until explicit release. */
    override fun tryAcquirePublisherOwnership(): UnreadPublicationOwnership? {
        val connection = dataSource().connection
        try {
            connection.autoCommit = true
            val acquired =
                connection.prepareStatement(TRY_OWNER_LOCK_SQL).use { statement ->
                    statement.setLong(1, OWNER_LOCK_KEY)
                    statement.executeQuery().use { rows -> rows.next() && rows.getBoolean(1) }
                }
            if (!acquired) {
                connection.close()
                return null
            }
            return SessionPublisherOwnership(connection)
        } catch (failure: Exception) {
            runCatching { connection.close() }
            throw failure
        }
    }

    private fun dataSource(): DataSource =
        checkNotNull(jdbc.jdbcTemplate.dataSource) { "Notifications DataSource is unavailable" }

    private fun requirePageSize(limit: Int) {
        require(limit in 1..MAX_PAGE_SIZE) { "Unread publication page size is outside its bound" }
    }

    private fun validateScope(scope: UnreadPublicationScope) {
        val valid =
            when (scope.change) {
                CHANGE_CHANNEL_ACTIVITY,
                CHANGE_CHANNEL_FENCED ->
                    scope.channelId != null &&
                        scope.recipientUserId == null &&
                        scope.membershipId == null
                CHANGE_CHANNEL_READ ->
                    scope.channelId != null &&
                        scope.recipientUserId != null &&
                        scope.membershipId != null
                CHANGE_MARK_ALL_BATCH,
                CHANGE_MEMBERSHIP ->
                    scope.channelId == null &&
                        scope.recipientUserId != null &&
                        scope.membershipId != null
                else -> false
            }
        require(valid) { "Unread publication scope does not match its change type" }
    }

    private fun parameters(scope: UnreadPublicationScope): MapSqlParameterSource =
        MapSqlParameterSource()
            .addValue("change", scope.change)
            .addValue("serverId", scope.serverId)
            .addValue("channelId", scope.channelId, Types.OTHER)
            .addValue("recipientUserId", scope.recipientUserId, Types.OTHER)
            .addValue("membershipId", scope.membershipId, Types.OTHER)

    private fun publicationParameters(
        publication: PendingUnreadPublication
    ): MapSqlParameterSource =
        parameters(publication.scope)
            .addValue("scopeEpoch", publication.scopeEpoch)
            .addValue("scopeRevision", publication.scopeRevision)
            .addValue("publicationId", publication.publicationId)

    private fun java.sql.ResultSet.toPublication(): PendingUnreadPublication =
        PendingUnreadPublication(
            scope =
                UnreadPublicationScope(
                    change = getString("change"),
                    serverId = getObject("server_id", UUID::class.java),
                    channelId = getObject("channel_id", UUID::class.java),
                    recipientUserId = getObject("recipient_user_id", UUID::class.java),
                    membershipId = getObject("membership_id", UUID::class.java),
                ),
            scopeEpoch = getObject("scope_epoch", UUID::class.java),
            scopeRevision = getLong("scope_revision"),
            publicationId = getObject("publication_id", UUID::class.java),
            occurredAt = getObject("occurred_at", OffsetDateTime::class.java).toInstant(),
        )

    private class SessionPublisherOwnership(private val connection: Connection) :
        UnreadPublicationOwnership {
        override fun isValid(): Boolean =
            try {
                if (connection.isClosed) return false
                connection.prepareStatement("SELECT 1").use { statement ->
                    statement.executeQuery().use { rows -> rows.next() }
                }
            } catch (_: Exception) {
                false
            }

        override fun close() {
            try {
                if (!connection.isClosed) {
                    connection.prepareStatement(RELEASE_OWNER_LOCK_SQL).use { statement ->
                        statement.setLong(1, OWNER_LOCK_KEY)
                        statement.executeQuery().use { it.next() }
                    }
                }
            } catch (_: Exception) {
                // Closing a broken reserved connection releases a surviving server-side lock.
            } finally {
                runCatching { connection.close() }
            }
        }
    }

    private companion object {
        const val MAX_PAGE_SIZE = 100
        const val MAX_PENDING_SCOPES = 100_000L
        const val ADMISSION_LOCK_KEY = -26_926_900_420_126L
        const val OWNER_LOCK_KEY = 26_926_900_420_126L

        const val CHANGE_CHANNEL_ACTIVITY = "channel_activity"
        const val CHANGE_CHANNEL_READ = "channel_read"
        const val CHANGE_MARK_ALL_BATCH = "mark_all_batch"
        const val CHANGE_MEMBERSHIP = "membership"
        const val CHANGE_CHANNEL_FENCED = "channel_fenced"

        private const val UNRESOLVED =
            "scope_revision > GREATEST(published_revision, COALESCE(dead_lettered_revision, 0))"
        private const val KEY_MATCH =
            """
            change = :change
            AND server_id = :serverId
            AND channel_id IS NOT DISTINCT FROM CAST(:channelId AS uuid)
            AND recipient_user_id IS NOT DISTINCT FROM CAST(:recipientUserId AS uuid)
            AND membership_id IS NOT DISTINCT FROM CAST(:membershipId AS uuid)
            """

        private val ADMISSION_LOCK_SQL = "SELECT pg_advisory_xact_lock($ADMISSION_LOCK_KEY)"

        private val EXISTING_PENDING_SQL =
            """
            SELECT $UNRESOLVED AS pending
            FROM unread_publication_outbox
            WHERE $KEY_MATCH
            FOR UPDATE
            """
                .trimIndent()

        private val PENDING_COUNT_SQL =
            """
            SELECT count(*)
            FROM unread_publication_outbox
            WHERE $UNRESOLVED
            """
                .trimIndent()

        private val RECORD_SQL =
            """
            INSERT INTO unread_publication_outbox(
                change, server_id, channel_id, recipient_user_id, membership_id,
                scope_epoch, scope_revision, publication_id, occurred_at,
                published_revision, published_at, pending_since, attempt_count,
                serialization_failure_count, next_attempt_at,
                dead_lettered_revision, dead_letter_checkpoint_seq, dead_lettered_at
            ) VALUES (
                :change, :serverId, :channelId, :recipientUserId, :membershipId,
                gen_random_uuid(), 1, gen_random_uuid(), date_trunc('milliseconds', transaction_timestamp()),
                0, NULL, date_trunc('milliseconds', transaction_timestamp()), 0,
                0, clock_timestamp(), NULL, NULL, NULL
            )
            ON CONFLICT (change, server_id, channel_id, recipient_user_id, membership_id)
            DO UPDATE SET
                scope_revision = unread_publication_outbox.scope_revision + 1,
                publication_id = gen_random_uuid(),
                occurred_at = date_trunc('milliseconds', transaction_timestamp()),
                pending_since = CASE
                    WHEN unread_publication_outbox.scope_revision > GREATEST(
                        unread_publication_outbox.published_revision,
                        COALESCE(unread_publication_outbox.dead_lettered_revision, 0)
                    ) THEN unread_publication_outbox.pending_since
                    ELSE date_trunc('milliseconds', transaction_timestamp())
                END,
                attempt_count = 0,
                serialization_failure_count = 0,
                next_attempt_at = clock_timestamp(),
                dead_lettered_revision = NULL,
                dead_letter_checkpoint_seq = NULL,
                dead_lettered_at = NULL
            RETURNING change, server_id, channel_id, recipient_user_id, membership_id,
                scope_epoch, scope_revision, publication_id, occurred_at
            """
                .trimIndent()

        private val PENDING_SQL =
            """
            SELECT change, server_id, channel_id, recipient_user_id, membership_id,
                   scope_epoch, scope_revision, publication_id, occurred_at
            FROM unread_publication_outbox
            WHERE $UNRESOLVED
            ORDER BY pending_since, occurred_at, change, server_id,
                     channel_id NULLS FIRST, recipient_user_id NULLS FIRST, membership_id NULLS FIRST
            LIMIT :limit
            """
                .trimIndent()

        private val DUE_PENDING_SQL =
            """
            SELECT change, server_id, channel_id, recipient_user_id, membership_id,
                   scope_epoch, scope_revision, publication_id, occurred_at
            FROM unread_publication_outbox
            WHERE $UNRESOLVED
              AND serialization_failure_count < 5
              AND next_attempt_at <= clock_timestamp()
              AND NOT EXISTS (
                  SELECT 1
                  FROM server_deletions
                  WHERE server_deletions.server_id = unread_publication_outbox.server_id
              )
            ORDER BY next_attempt_at, pending_since, occurred_at, change, server_id,
                     channel_id NULLS FIRST, recipient_user_id NULLS FIRST, membership_id NULLS FIRST
            LIMIT :limit
            """
                .trimIndent()

        private val MARK_PUBLISHED_SQL =
            """
            UPDATE unread_publication_outbox
            SET published_revision = :scopeRevision,
                published_at = clock_timestamp(),
                pending_since = NULL,
                attempt_count = 0,
                serialization_failure_count = 0,
                next_attempt_at = NULL,
                dead_lettered_revision = NULL,
                dead_letter_checkpoint_seq = NULL,
                dead_lettered_at = NULL
            WHERE $KEY_MATCH
              AND scope_epoch = :scopeEpoch
              AND scope_revision = :scopeRevision
              AND publication_id = :publicationId
              AND $UNRESOLVED
            """
                .trimIndent()

        private val NOTE_RETRY_SQL =
            """
            UPDATE unread_publication_outbox
            SET attempt_count = attempt_count + 1,
                serialization_failure_count = serialization_failure_count
                    + CASE WHEN :permanentFailure THEN 1 ELSE 0 END,
                next_attempt_at = clock_timestamp() + (
                    LEAST(
                        30000,
                        FLOOR((CASE attempt_count
                            WHEN 0 THEN 250
                            WHEN 1 THEN 1000
                            WHEN 2 THEN 4000
                            WHEN 3 THEN 16000
                            ELSE 30000
                        END) * (0.8 + random() * 0.4))::bigint
                    ) * interval '1 millisecond'
                )
            WHERE $KEY_MATCH
              AND scope_epoch = :scopeEpoch
              AND scope_revision = :scopeRevision
              AND publication_id = :publicationId
              AND serialization_failure_count < 5
              AND $UNRESOLVED
            """
                .trimIndent()

        private val CHECKPOINT_SNAPSHOT_SQL =
            """
            WITH snapshot_time AS MATERIALIZED (
                SELECT date_trunc('milliseconds', clock_timestamp()) AS checked_at
            ), pending_rows AS MATERIALIZED (
                SELECT outbox.*
                FROM unread_publication_outbox AS outbox
                WHERE outbox.$UNRESOLVED
            ), poison AS MATERIALIZED (
                SELECT *
                FROM pending_rows
                WHERE serialization_failure_count >= 5
                ORDER BY pending_since, change, server_id
                LIMIT :limit
            )
            SELECT snapshot_time.checked_at,
                   NOT EXISTS (SELECT 1 FROM pending_rows) AS caught_up,
                   CASE
                       WHEN NOT EXISTS (SELECT 1 FROM pending_rows) THEN 0
                       ELSE LEAST(
                           60000,
                           GREATEST(
                               1,
                               CEIL(EXTRACT(EPOCH FROM (
                                   snapshot_time.checked_at -
                                   (SELECT min(pending_since) FROM pending_rows)
                               )) * 1000)::bigint
                           )
                       )
                   END AS oldest_pending_ms,
                   poison.change, poison.server_id, poison.channel_id,
                   poison.recipient_user_id, poison.membership_id,
                   poison.scope_epoch, poison.scope_revision, poison.publication_id,
                   poison.occurred_at
            FROM snapshot_time
            LEFT JOIN poison ON true
            """
                .trimIndent()

        private val MARK_DEAD_LETTERED_SQL =
            """
            UPDATE unread_publication_outbox
            SET dead_lettered_revision = :scopeRevision,
                dead_letter_checkpoint_seq = :checkpointSeq,
                dead_lettered_at = clock_timestamp(),
                pending_since = NULL,
                next_attempt_at = NULL
            WHERE $KEY_MATCH
              AND scope_epoch = :scopeEpoch
              AND scope_revision = :scopeRevision
              AND publication_id = :publicationId
              AND serialization_failure_count >= 5
              AND $UNRESOLVED
            """
                .trimIndent()

        private val DELETE_RETIRED_SQL =
            """
            WITH candidates AS (
                SELECT outbox.ctid
                FROM unread_publication_outbox AS outbox
                WHERE outbox.scope_revision <= GREATEST(
                        outbox.published_revision, COALESCE(outbox.dead_lettered_revision, 0)
                    )
                  AND COALESCE(outbox.dead_lettered_at, outbox.published_at, outbox.occurred_at)
                        <= clock_timestamp() - interval '24 hours'
                  AND (
                      outbox.change = 'channel_fenced'
                      OR (
                          outbox.change = 'channel_activity'
                          AND NOT EXISTS (
                              SELECT 1 FROM channel_activity AS activity
                              WHERE activity.channel_id = outbox.channel_id
                                AND activity.server_id = outbox.server_id
                                AND NOT activity.is_deleted
                          )
                      )
                      OR (
                          outbox.change = 'channel_read'
                          AND NOT EXISTS (
                              SELECT 1
                              FROM membership_read_scopes AS membership
                              JOIN channel_activity AS activity
                                ON activity.channel_id = outbox.channel_id
                               AND activity.server_id = outbox.server_id
                              WHERE membership.membership_id = outbox.membership_id
                                AND membership.server_id = outbox.server_id
                                AND membership.user_id = outbox.recipient_user_id
                                AND membership.is_active
                                AND NOT activity.is_deleted
                          )
                      )
                      OR (
                          outbox.change IN ('mark_all_batch', 'membership')
                          AND NOT EXISTS (
                              SELECT 1 FROM membership_read_scopes AS membership
                              WHERE membership.membership_id = outbox.membership_id
                                AND membership.server_id = outbox.server_id
                                AND membership.user_id = outbox.recipient_user_id
                                AND membership.is_active
                          )
                      )
                  )
                ORDER BY COALESCE(outbox.dead_lettered_at, outbox.published_at, outbox.occurred_at),
                         outbox.change, outbox.server_id
                LIMIT :limit
                FOR UPDATE OF outbox SKIP LOCKED
            )
            DELETE FROM unread_publication_outbox AS outbox
            USING candidates
            WHERE outbox.ctid = candidates.ctid
            """
                .trimIndent()

        private const val TRY_OWNER_LOCK_SQL = "SELECT pg_try_advisory_lock(?)"
        private const val RELEASE_OWNER_LOCK_SQL = "SELECT pg_advisory_unlock(?)"
    }
}
