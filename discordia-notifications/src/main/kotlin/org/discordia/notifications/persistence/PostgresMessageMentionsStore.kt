package org.discordia.notifications.persistence

import java.util.UUID
import org.discordia.notifications.application.HistoryLiveCues
import org.discordia.notifications.application.MentionIdentityConflictException
import org.discordia.notifications.application.MentionProjectionLagException
import org.discordia.notifications.application.MessageMentionsStore
import org.discordia.notifications.application.NOTIFICATION_HISTORY_DAYS
import org.discordia.notifications.application.PushDeliveryRecorder
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.contract.MessageMentionsCreatedEvent
import org.discordia.notifications.contract.MessageMentionsCreatedPayload
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional

/**
 * Stores pending high-waters and separate content-free recent creation facts, and queues push
 * notices for newly recorded facts in the same transaction. The shared server fence lock serializes
 * this writer with reads, membership changes and deletion cleanup. Membership rows precede the
 * channel advisory lock. Source lag rolls back the entire audience; departed incarnations and
 * terminal fences are quiet, so replay cannot resurrect their state.
 */
@Repository
@Profile("!migration")
class PostgresMessageMentionsStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val publications: UnreadPublicationStore,
    private val push: PushDeliveryRecorder,
    private val live: HistoryLiveCues = HistoryLiveCues.NONE,
) : MessageMentionsStore {
    /**
     * Enlists in the application transaction before any lock or write. Every recipient identity is
     * checked before the bulk upsert; returned rows alone advance invalidations. If outbox
     * admission fails after some scopes coalesce, the caller must roll back both those revisions
     * and all rows.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    override fun record(event: MessageMentionsCreatedEvent): Int {
        val payload = event.payload
        if (jdbc.lockServerAndCheckDeleted(payload.serverId)) return 0
        val parameters =
            parameters(payload)
                .addValue("event", event.id)
                .addValue("message", payload.messageId)
                .addValue("occurred", event.occurredAt.atOffset(java.time.ZoneOffset.UTC))
        val activity = activity(parameters)
        if (activity != null && activity.serverId != payload.serverId)
            throw MentionIdentityConflictException()
        if (activity?.deleted == true) return 0
        val members = memberships(parameters)
        validateMemberships(payload, members)
        if (members.none { it.active }) return 0
        jdbc.query(CHANNEL_LOCK, parameters) { _, _ -> Unit }
        if (activity == null || activity.sequence < payload.sequence)
            throw MentionProjectionLagException()
        val recorded = recordHistory(parameters)
        val users = payload.recipients.associate { it.membershipId to it.userId }
        // Only users whose entry this delivery inserted are told, so a replay announces nothing.
        live.historyChanged(recorded.map(users::getValue))
        push.recordMentions(
            payload.serverId,
            payload.channelId,
            payload.messageId,
            payload.sequence,
            event.occurredAt,
            recorded,
        )
        val changed =
            jdbc.query(UPSERT, parameters) { row, _ ->
                row.getObject("membership_id", UUID::class.java)
            }
        changed.forEach { membership ->
            publications.record(
                UnreadPublicationScope(
                    change = "membership",
                    serverId = payload.serverId,
                    recipientUserId = users.getValue(membership),
                    membershipId = membership,
                )
            )
        }
        return changed.size
    }

    /**
     * History is independent of read progress and high-water coalescing. The audience is already
     * locked/validated, so creation facts and pending invalidations share one atomic outcome.
     * Existing immutable identities must match; replay never overwrites content or extends expiry.
     *
     * Returns the memberships whose fact this delivery inserted. Push notices are queued only for
     * them, which makes the stored fact the replay guard: a redelivered event inserts no fact and
     * so queues no second notice.
     */
    private fun recordHistory(parameters: MapSqlParameterSource): List<UUID> {
        val inserted =
            jdbc.query(INSERT_HISTORY, parameters) { row, _ ->
                row.getObject("membership_id", UUID::class.java)
            }
        if (jdbc.queryForObject(CONFLICTING_HISTORY, parameters, Boolean::class.java) == true)
            throw MentionIdentityConflictException()
        return inserted
    }

    /** Bulk identity validation prevents both cross-user leakage and partial audience intake. */
    private fun validateMemberships(payload: MessageMentionsCreatedPayload, members: List<Member>) {
        val expected = payload.recipients.associate { it.membershipId to it.userId }
        if (members.any { it.server != payload.serverId || expected[it.id] != it.user })
            throw MentionIdentityConflictException()
        if (members.size != expected.size) throw MentionProjectionLagException()
    }

    private fun parameters(payload: MessageMentionsCreatedPayload) =
        MapSqlParameterSource()
            .addValue("server", payload.serverId)
            .addValue("channel", payload.channelId)
            .addValue("sequence", payload.sequence)
            .addValue("historyDays", NOTIFICATION_HISTORY_DAYS)
            .addValue("memberships", payload.recipients.map { it.membershipId })

    /** Stable row order agrees with other membership writers under the shared server fence. */
    private fun memberships(parameters: MapSqlParameterSource): List<Member> =
        jdbc.query(MEMBERSHIPS, parameters) { row, _ ->
            Member(
                row.getObject("membership_id", UUID::class.java),
                row.getObject("user_id", UUID::class.java),
                row.getObject("server_id", UUID::class.java),
                row.getBoolean("is_active"),
            )
        }

    private fun activity(parameters: MapSqlParameterSource): Activity? =
        jdbc
            .query(ACTIVITY, parameters) { row, _ ->
                Activity(
                    row.getObject("server_id", UUID::class.java),
                    row.getLong("latest_message_sequence"),
                    row.getBoolean("is_deleted"),
                )
            }
            .singleOrNull()

    private data class Member(val id: UUID, val user: UUID, val server: UUID, val active: Boolean)

    private data class Activity(val serverId: UUID, val sequence: Long, val deleted: Boolean)

    private companion object {
        val INSERT_HISTORY =
            """
            INSERT INTO notification_history(user_id,membership_id,server_id,channel_id,message_id,
                source_event_id,sequence,occurred_at,expires_at)
            SELECT user_id,membership_id,:server,:channel,:message,:event,:sequence,:occurred,
                LEAST(CAST(:occurred AS timestamptz),CURRENT_TIMESTAMP)+make_interval(days => :historyDays)
            FROM membership_read_scopes WHERE membership_id IN (:memberships) AND is_active
                AND CAST(:occurred AS timestamptz)>CURRENT_TIMESTAMP-make_interval(days => :historyDays)
            ON CONFLICT (user_id,message_id) DO NOTHING
            RETURNING membership_id
            """
                .trimIndent()
        val CONFLICTING_HISTORY =
            """
            SELECT EXISTS (SELECT 1 FROM notification_history h
            JOIN membership_read_scopes m ON m.user_id=h.user_id
            WHERE m.membership_id IN (:memberships) AND m.is_active AND h.message_id=:message
                AND (h.membership_id<>m.membership_id OR h.server_id<>:server OR h.channel_id<>:channel
                    OR h.source_event_id<>:event OR h.sequence<>:sequence OR h.occurred_at<>:occurred))
            """
                .trimIndent()
        const val CHANNEL_LOCK =
            "SELECT pg_advisory_xact_lock(hashtextextended(CAST(:channel AS text), 0))"
        const val ACTIVITY =
            "SELECT server_id, latest_message_sequence, is_deleted FROM channel_activity WHERE channel_id = :channel"
        val MEMBERSHIPS =
            """
            SELECT membership_id, user_id, server_id, is_active FROM membership_read_scopes
            WHERE membership_id IN (:memberships) ORDER BY membership_id FOR UPDATE
            """
                .trimIndent()
        val UPSERT =
            """
            INSERT INTO channel_mentions(membership_id, server_id, channel_id, mention_sequence)
            SELECT scope.membership_id, :server, :channel, :sequence
            FROM membership_read_scopes AS scope
            LEFT JOIN channel_reads AS reads ON reads.membership_id = scope.membership_id
                AND reads.server_id = :server AND reads.channel_id = :channel
            WHERE scope.membership_id IN (:memberships) AND scope.server_id = :server
                AND scope.is_active AND COALESCE(reads.read_sequence, 0) < :sequence
            ON CONFLICT (membership_id, channel_id) DO UPDATE
                SET mention_sequence = EXCLUDED.mention_sequence
                WHERE channel_mentions.mention_sequence < EXCLUDED.mention_sequence
            RETURNING membership_id
            """
                .trimIndent()
    }
}
