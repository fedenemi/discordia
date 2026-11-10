package org.discordia.notifications.persistence

import java.sql.ResultSet
import java.time.OffsetDateTime
import java.util.UUID
import org.discordia.notifications.application.*
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Transactional

/**
 * Owns finite user/time pages and short retention transactions. The user index supplies creation
 * order without walking every community. Inactive scopes are hidden immediately by the existing
 * membership fence; expiry later reclaims their rows without an unbounded departure DELETE.
 */
@Repository
@Profile("!migration")
class PostgresNotificationHistoryStore(private val jdbc: NamedParameterJdbcTemplate) :
    NotificationHistoryStore {
    @Transactional(readOnly = true)
    override fun candidates(
        userId: UUID,
        limit: Int,
        cursor: UUID?,
    ): NotificationHistoryCandidatePage {
        require(limit in 1..50)
        val parameters =
            MapSqlParameterSource("user", userId)
                .addValue("limit", limit + 1)
                .addValue("days", NOTIFICATION_HISTORY_DAYS)
        val boundary =
            if (cursor == null) ""
            else {
                parameters.addValue("cursor", cursor)
                val anchor =
                    jdbc
                        .query(
                            "SELECT occurred_at FROM notification_history WHERE $RECENT AND message_id=:cursor",
                            parameters,
                        ) { row, _ ->
                            row.getObject("occurred_at", OffsetDateTime::class.java)
                        }
                        .singleOrNull() ?: throw NotificationHistoryCursorException()
                parameters.addValue("before", anchor)
                " AND (occurred_at,message_id) < (:before,:cursor)"
            }
        val page =
            "(SELECT * FROM notification_history WHERE $RECENT$boundary ORDER BY occurred_at DESC,message_id DESC LIMIT :limit)"
        val rows =
            jdbc.query(
                "${project(page)} ORDER BY h.occurred_at DESC,h.message_id DESC",
                parameters,
            ) { row, _ ->
                candidate(row)
            }
        return NotificationHistoryCandidatePage(
            rows.take(limit),
            if (rows.size > limit) rows[limit - 1].item.id else null,
        )
    }

    /**
     * Repeats local authorization after external I/O. Matching complete candidate identity rejects
     * a replaced/expired row, and the single statement cannot combine two local membership states.
     * No row lock or database resource survives across the Servers request.
     */
    @Transactional(readOnly = true)
    override fun visible(
        userId: UUID,
        items: List<NotificationHistoryCandidate>,
    ): List<NotificationHistoryItem> {
        if (items.isEmpty()) return emptyList()
        require(items.size <= 50)
        val expected = items.associateBy { it.item.id }
        val parameters =
            MapSqlParameterSource("user", userId)
                .addValue("ids", expected.keys)
                .addValue("days", NOTIFICATION_HISTORY_DAYS)
        return jdbc
            .query(
                "${project("notification_history")} WHERE h.user_id=:user AND h.message_id IN (:ids) ORDER BY h.occurred_at DESC,h.message_id DESC",
                parameters,
            ) { row, _ ->
                candidate(row)
            }
            .filter { it.locallyVisible && expected[it.item.id] == it }
            .map { it.item }
    }

    /**
     * Expiry never acknowledges source delivery; it only reclaims at most 100 already-owned rows.
     */
    @Transactional
    override fun purgeExpired(): Int =
        jdbc.update(
            """DELETE FROM notification_history WHERE (membership_id,message_id) IN (
        SELECT membership_id,message_id FROM notification_history WHERE expires_at<=CURRENT_TIMESTAMP
        ORDER BY expires_at,membership_id,message_id LIMIT 100 FOR UPDATE SKIP LOCKED)""",
            emptyMap<String, Any>(),
        )

    private fun candidate(row: ResultSet) =
        NotificationHistoryCandidate(
            NotificationHistoryItem(
                row.getObject("message_id", UUID::class.java),
                row.getObject("server_id", UUID::class.java),
                row.getObject("channel_id", UUID::class.java),
                row.getLong("sequence").toString(),
                row.getObject("occurred_at", OffsetDateTime::class.java).toInstant(),
            ),
            row.getObject("membership_id", UUID::class.java),
            row.getBoolean("locally_visible"),
        )

    private companion object {
        const val RECENT =
            "user_id=:user AND occurred_at<=CURRENT_TIMESTAMP AND occurred_at>CURRENT_TIMESTAMP-make_interval(days => :days)"

        /** Both read passes share one local fence; only trusted SQL source text is interpolated. */
        fun project(source: String) =
            """
            SELECT h.*, (m.user_id=:user AND m.is_active AND NOT c.is_deleted
                AND h.expires_at>CURRENT_TIMESTAMP AND h.occurred_at<=CURRENT_TIMESTAMP
                AND h.occurred_at>CURRENT_TIMESTAMP-make_interval(days => :days)
                AND NOT EXISTS (SELECT 1 FROM server_deletions d WHERE d.server_id=h.server_id)
                AND NOT EXISTS (SELECT 1 FROM membership_read_scopes other
                    WHERE other.user_id=:user AND other.server_id=h.server_id AND other.is_active
                        AND other.membership_id<>h.membership_id)) AS locally_visible
            FROM $source h
            JOIN membership_read_scopes m ON m.membership_id=h.membership_id AND m.server_id=h.server_id
            JOIN channel_activity c ON c.channel_id=h.channel_id AND c.server_id=h.server_id
            """
                .trimIndent()
    }
}
