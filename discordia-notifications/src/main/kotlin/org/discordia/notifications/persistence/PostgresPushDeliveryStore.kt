package org.discordia.notifications.persistence

import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.PUSH_MAX_AGE
import org.discordia.notifications.application.PushClaim
import org.discordia.notifications.application.PushDeliveryRecorder
import org.discordia.notifications.application.PushDeliveryStore
import org.discordia.notifications.application.PushKind
import org.discordia.notifications.application.PushNotice
import org.discordia.notifications.application.PushPlatform
import org.discordia.notifications.config.PushProperties
import org.discordia.notifications.contract.DirectMessageCreatedPayload
import org.discordia.notifications.contract.PrivateCallRingEndedPayload
import org.discordia.notifications.contract.PrivateCallRingOutcome
import org.discordia.notifications.contract.PrivateCallRingingPayload
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Propagation
import org.springframework.transaction.annotation.Transactional

/**
 * PostgreSQL queue of pending push notices, one row per device and source message.
 *
 * Rows are written in the same transaction that projects the source event, so an event either
 * produces both its local state and its notices or neither. The same persisted policy is evaluated
 * twice: at intake (to avoid queueing work nobody may receive) and again when a worker claims the
 * row (so changes committed in between win). The policy is the one owned by DIS-76/DIS-77: hard
 * server/channel mutes dominate, then the channel mode, then the server mode, defaulting to `all`;
 * `none` blocks mention notices. The account switch and a 10-minute freshness bound apply to every
 * kind. Rows disappear after success, a permanent failure, discard or the fourth attempt, so this
 * table is a queue, not a delivery history.
 *
 * A private call owns one row per device, keyed by the call ID. The ringing row carries the ring
 * deadline and is discarded, not sent, after it. When ringing stops the row is replaced in place by
 * the ended notice, which also cancels a ring that was never sent. Outcomes are recorded only for
 * the attempt and kind a worker claimed, so a ringing request that was still in flight when the row
 * was replaced cannot complete or retry the ended notice that took its place.
 */
@Repository
@Profile("!migration")
class PostgresPushDeliveryStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val properties: PushProperties,
) : PushDeliveryRecorder, PushDeliveryStore {
    /**
     * Queues notices for the given newly recorded mention audience in the caller's transaction. The
     * caller passes only memberships whose mention fact was inserted by this delivery, so replaying
     * the source event cannot queue a second notice. Recipients who already read through the
     * mentioned sequence are skipped.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    override fun recordMentions(
        serverId: UUID,
        channelId: UUID,
        messageId: UUID,
        sequence: Long,
        occurredAt: Instant,
        membershipIds: List<UUID>,
    ): Int {
        if (!properties.enabled || membershipIds.isEmpty()) return 0
        val parameters =
            parameters(messageId, occurredAt)
                .addValue("server", serverId)
                .addValue("channel", channelId)
                .addValue("sequence", sequence)
                .addValue("memberships", membershipIds)
        return jdbc.update(INSERT_MENTIONS_SQL, parameters)
    }

    /**
     * Queues one notice per registered recipient device. Direct messages have no server or channel
     * scope, so only the account switch and freshness apply. A redelivered event within the
     * freshness window can queue a second notice after the first completed; the shared message tag
     * makes the client replace rather than stack it.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    override fun recordDirectMessage(payload: DirectMessageCreatedPayload): Int {
        if (!properties.enabled) return 0
        val parameters =
            parameters(payload.messageId, payload.createdAt)
                .addValue("recipient", payload.recipientId)
                .addValue("conversation", payload.conversationId)
                .addValue("author", payload.authorId)
        return jdbc.update(INSERT_DIRECT_MESSAGE_SQL, parameters)
    }

    /**
     * Queues one ringing notice per registered callee device while the ring deadline is still
     * ahead. An existing row for the call is left alone: it is either a duplicate of this event or
     * the ended notice that overtook it, and neither may be turned back into a ring.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    override fun recordCallRinging(payload: PrivateCallRingingPayload): Int {
        if (!properties.enabled) return 0
        val parameters =
            parameters(payload.callId, payload.startedAt)
                .addValue("recipient", payload.calleeId)
                .addValue("conversation", payload.conversationId)
                .addValue("author", payload.callerId)
                .addValue("expires", payload.ringDeadline.atOffset(ZoneOffset.UTC))
        return jdbc.update(INSERT_CALL_RINGING_SQL, parameters)
    }

    /**
     * Queues the ended notice for every registered callee device, replacing a ringing row that is
     * still pending or leased. Replacing resets the attempt counter because it is a different
     * notice. A redelivered ended event leaves an existing ended row untouched; after that row
     * completed it can queue one more quiet notice, which the shared call tag replaces on the
     * device.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    override fun recordCallRingEnded(payload: PrivateCallRingEndedPayload): Int {
        if (!properties.enabled) return 0
        val parameters =
            parameters(payload.callId, payload.endedAt)
                .addValue("recipient", payload.calleeId)
                .addValue("conversation", payload.conversationId)
                .addValue("author", payload.callerId)
                .addValue("outcome", payload.outcome)
        return jdbc.update(UPSERT_CALL_ENDED_SQL, parameters)
    }

    /**
     * Locks the oldest due row with `SKIP LOCKED`, so concurrent workers never claim the same row,
     * then re-evaluates freshness, attempts and policy. Ineligible rows are deleted. Eligible rows
     * receive the next attempt number and a lease that hides them until the worker reports back or
     * the lease expires after a crash.
     */
    @Transactional
    override fun claimNext(lease: Duration): PushClaim {
        val due =
            jdbc
                .query(DUE_SQL, MapSqlParameterSource()) { row, _ ->
                    MapSqlParameterSource("installation", row.getObject("installation_id"))
                        .addValue("message", row.getObject("message_id"))
                }
                .singleOrNull() ?: return PushClaim.Empty
        val candidate =
            jdbc
                .query(
                    CANDIDATE_SQL,
                    due.addValue("maxAgeMinutes", PUSH_MAX_AGE.toMinutes().toInt()),
                    ::candidate,
                )
                .single()
        if (!candidate.permitted || candidate.attempts >= 4) {
            jdbc.update(DELETE_SQL, due)
            return PushClaim.Discarded
        }
        val attempt =
            jdbc.queryForObject(
                CLAIM_SQL,
                due.addValue("leaseSeconds", lease.toSeconds()),
                Int::class.java,
            )!!
        return PushClaim.Ready(candidate.notice, attempt)
    }

    /** Deletes the row only if no newer attempt or replacing notice took it over meanwhile. */
    @Transactional
    override fun complete(notice: PushNotice, attempt: Int) {
        jdbc.update("$DELETE_SQL AND $SAME_CLAIM", key(notice, attempt))
    }

    /** Schedules the next attempt for the same claimed attempt only. */
    @Transactional
    override fun retry(notice: PushNotice, attempt: Int, delay: Duration) {
        jdbc.update(
            """UPDATE push_deliveries SET next_attempt_at = clock_timestamp() + make_interval(secs => :delay)
            WHERE installation_id = :installation AND message_id = :message AND $SAME_CLAIM""",
            key(notice, attempt).addValue("delay", delay.toSeconds()),
        )
    }

    /**
     * Deletes a registration FCM rejected, including its pending deliveries. The token comparison
     * keeps a registration the client refreshed while this request was in flight.
     */
    @Transactional
    override fun removeDevice(notice: PushNotice) {
        jdbc.update(
            "DELETE FROM push_devices WHERE installation_id = :installation AND token = :token",
            MapSqlParameterSource("installation", notice.installationId)
                .addValue("token", notice.token),
        )
    }

    private fun parameters(messageId: UUID, occurredAt: Instant) =
        MapSqlParameterSource("message", messageId)
            .addValue("occurred", occurredAt.atOffset(ZoneOffset.UTC))
            .addValue("maxAgeMinutes", PUSH_MAX_AGE.toMinutes().toInt())

    private fun key(notice: PushNotice, attempt: Int) =
        MapSqlParameterSource("installation", notice.installationId)
            .addValue("message", notice.messageId)
            .addValue("attempt", attempt)
            .addValue("kind", notice.kind.wire)

    private fun candidate(row: java.sql.ResultSet, @Suppress("UNUSED_PARAMETER") index: Int) =
        Candidate(
            PushNotice(
                installationId = row.getObject("installation_id", UUID::class.java),
                messageId = row.getObject("message_id", UUID::class.java),
                platform = PushPlatform.fromWire(row.getString("platform"))!!,
                token = row.getString("token"),
                kind = PushKind.entries.single { it.wire == row.getString("kind") },
                serverId = row.getObject("server_id", UUID::class.java),
                channelId = row.getObject("channel_id", UUID::class.java),
                conversationId = row.getObject("conversation_id", UUID::class.java),
                authorId = row.getObject("author_id", UUID::class.java),
                callOutcome = row.getString("call_outcome")?.let(PrivateCallRingOutcome::fromWire),
            ),
            row.getInt("attempt_count"),
            row.getBoolean("permitted"),
        )

    private data class Candidate(val notice: PushNotice, val attempts: Int, val permitted: Boolean)

    private companion object {
        /** Hard mutes, then channel mode, then server mode; `none` blocks mention notices. */
        fun mentionPolicy(membership: String, server: String, channel: String) =
            """NOT EXISTS (SELECT 1 FROM notification_mutes x WHERE x.membership_id = $membership
                AND x.server_id = $server
                AND (x.scope_type = 'server' OR (x.scope_type = 'channel' AND x.scope_id = $channel)))
            AND COALESCE(
                (SELECT p.mode FROM notification_preferences p WHERE p.membership_id = $membership
                    AND p.scope_type = 'channel' AND p.scope_id = $channel),
                (SELECT p.mode FROM notification_preferences p WHERE p.membership_id = $membership
                    AND p.scope_type = 'server'),
                'all') <> 'none'"""

        fun accountEnabled(user: String) =
            "COALESCE((SELECT s.push_enabled FROM push_settings s WHERE s.user_id = $user), TRUE)"

        const val FRESH = "> CURRENT_TIMESTAMP - make_interval(mins => :maxAgeMinutes)"

        val INSERT_MENTIONS_SQL =
            """INSERT INTO push_deliveries(installation_id, message_id, user_id, kind, server_id,
                channel_id, membership_id, occurred_at, next_attempt_at)
            SELECT d.installation_id, :message, m.user_id, 'mention', m.server_id, :channel,
                m.membership_id, :occurred, CURRENT_TIMESTAMP
            FROM membership_read_scopes m
            JOIN push_devices d ON d.user_id = m.user_id
            LEFT JOIN channel_reads r ON r.membership_id = m.membership_id
                AND r.server_id = m.server_id AND r.channel_id = :channel
            WHERE m.membership_id IN (:memberships) AND m.server_id = :server AND m.is_active
                AND COALESCE(r.read_sequence, 0) < :sequence
                AND CAST(:occurred AS timestamptz) $FRESH
                AND ${accountEnabled("m.user_id")}
                AND ${mentionPolicy("m.membership_id", ":server", ":channel")}
            ON CONFLICT (installation_id, message_id) DO NOTHING"""

        val INSERT_DIRECT_MESSAGE_SQL =
            """INSERT INTO push_deliveries(installation_id, message_id, user_id, kind,
                conversation_id, author_id, occurred_at, next_attempt_at)
            SELECT d.installation_id, :message, d.user_id, 'direct_message', :conversation, :author,
                :occurred, CURRENT_TIMESTAMP
            FROM push_devices d
            WHERE d.user_id = :recipient AND CAST(:occurred AS timestamptz) $FRESH
                AND ${accountEnabled("d.user_id")}
            ON CONFLICT (installation_id, message_id) DO NOTHING"""

        /** A ringing notice exists only while its deadline is ahead of the database clock. */
        val INSERT_CALL_RINGING_SQL =
            """INSERT INTO push_deliveries(installation_id, message_id, user_id, kind,
                conversation_id, author_id, occurred_at, expires_at, next_attempt_at)
            SELECT d.installation_id, :message, d.user_id, 'call', :conversation, :author,
                :occurred, :expires, CURRENT_TIMESTAMP
            FROM push_devices d
            WHERE d.user_id = :recipient AND CAST(:expires AS timestamptz) > CURRENT_TIMESTAMP
                AND CAST(:occurred AS timestamptz) $FRESH
                AND ${accountEnabled("d.user_id")}
            ON CONFLICT (installation_id, message_id) DO NOTHING"""

        /** Only a ringing row is replaced, so replaying the ended event resets nothing. */
        val UPSERT_CALL_ENDED_SQL =
            """INSERT INTO push_deliveries(installation_id, message_id, user_id, kind,
                conversation_id, author_id, call_outcome, occurred_at, next_attempt_at)
            SELECT d.installation_id, :message, d.user_id, 'call_ended', :conversation, :author,
                :outcome, :occurred, CURRENT_TIMESTAMP
            FROM push_devices d
            WHERE d.user_id = :recipient AND CAST(:occurred AS timestamptz) $FRESH
                AND ${accountEnabled("d.user_id")}
            ON CONFLICT (installation_id, message_id) DO UPDATE SET kind = EXCLUDED.kind,
                call_outcome = EXCLUDED.call_outcome, occurred_at = EXCLUDED.occurred_at,
                expires_at = NULL, attempt_count = 0, next_attempt_at = EXCLUDED.next_attempt_at
            WHERE push_deliveries.kind = 'call'"""

        /** Matches only the attempt and notice kind the reporting worker claimed. */
        const val SAME_CLAIM = "attempt_count = :attempt AND kind = :kind"

        const val DUE_SQL =
            """SELECT installation_id, message_id FROM push_deliveries
            WHERE next_attempt_at <= clock_timestamp()
            ORDER BY next_attempt_at, installation_id, message_id
            LIMIT 1 FOR UPDATE SKIP LOCKED"""

        val CANDIDATE_SQL =
            """SELECT pd.installation_id, pd.message_id, pd.kind, pd.server_id, pd.channel_id,
                pd.conversation_id, pd.author_id, pd.call_outcome, pd.attempt_count, d.platform,
                d.token,
                (pd.occurred_at $FRESH AND ${accountEnabled("pd.user_id")}
                    AND (pd.expires_at IS NULL OR pd.expires_at > clock_timestamp())
                    AND (pd.kind <> 'mention' OR (
                        EXISTS (SELECT 1 FROM membership_read_scopes m
                            WHERE m.membership_id = pd.membership_id AND m.is_active)
                        AND NOT EXISTS (SELECT 1 FROM server_deletions sd WHERE sd.server_id = pd.server_id)
                        AND NOT EXISTS (SELECT 1 FROM channel_activity ca
                            WHERE ca.channel_id = pd.channel_id AND ca.is_deleted)
                        AND ${mentionPolicy("pd.membership_id", "pd.server_id", "pd.channel_id")}))
                ) AS permitted
            FROM push_deliveries pd
            JOIN push_devices d ON d.installation_id = pd.installation_id AND d.user_id = pd.user_id
            WHERE pd.installation_id = :installation AND pd.message_id = :message"""

        const val CLAIM_SQL =
            """UPDATE push_deliveries SET attempt_count = attempt_count + 1,
                next_attempt_at = clock_timestamp() + make_interval(secs => :leaseSeconds)
            WHERE installation_id = :installation AND message_id = :message
            RETURNING attempt_count"""

        const val DELETE_SQL =
            "DELETE FROM push_deliveries WHERE installation_id = :installation AND message_id = :message"
    }
}
