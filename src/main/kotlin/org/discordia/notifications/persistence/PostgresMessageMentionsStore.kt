package org.discordia.notifications.persistence

import java.util.UUID
import org.discordia.notifications.application.MentionIdentityConflictException
import org.discordia.notifications.application.MentionProjectionLagException
import org.discordia.notifications.application.MessageMentionsStore
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.contract.MessageMentionsCreatedPayload
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional

/**
 * Stores one high-water per source membership/channel, not a notification history. The shared
 * server fence lock serializes this writer with reads, membership changes and deletion cleanup.
 * Membership rows precede the channel advisory lock. Source lag rolls back the entire audience;
 * departed incarnations and terminal fences are quiet, so replay cannot resurrect their state.
 */
@Repository
@Profile("!migration")
class PostgresMessageMentionsStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val publications: UnreadPublicationStore,
) : MessageMentionsStore {
    /**
     * Enlists in the application transaction before any lock or write. Every recipient identity is
     * checked before the bulk upsert; returned rows alone advance invalidations. If outbox
     * admission fails after some scopes coalesce, the caller must roll back both those revisions
     * and all rows.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    override fun record(payload: MessageMentionsCreatedPayload): Int {
        if (jdbc.lockServerAndCheckDeleted(payload.serverId)) return 0
        val parameters = parameters(payload)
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
        val changed =
            jdbc.query(UPSERT, parameters) { row, _ ->
                row.getObject("membership_id", UUID::class.java)
            }
        val users = payload.recipients.associate { it.membershipId to it.userId }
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
