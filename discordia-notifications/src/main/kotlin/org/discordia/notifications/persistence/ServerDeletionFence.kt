package org.discordia.notifications.persistence

import java.util.UUID
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate

/**
 * Acquires the one server-scoped transaction lock shared by every projection writer and returns
 * whether its irreversible deletion fence already exists. Callers must invoke this before taking
 * membership, channel, or outbox locks so cleanup and late deliveries have one lock order.
 */
internal fun NamedParameterJdbcTemplate.lockServerAndCheckDeleted(serverId: UUID): Boolean {
    val parameters = MapSqlParameterSource("serverId", serverId)
    query(SERVER_DELETION_LOCK_SQL, parameters) { _, _ -> Unit }.single()
    return queryForObject(SERVER_DELETION_EXISTS_SQL, parameters, Boolean::class.java)
        ?: error("Server deletion fence query returned no result")
}

private val SERVER_DELETION_LOCK_SQL =
    "SELECT pg_advisory_xact_lock(hashtextextended(CAST(:serverId AS text), 2))"

private val SERVER_DELETION_EXISTS_SQL =
    "SELECT EXISTS (SELECT 1 FROM server_deletions WHERE server_id = :serverId)"
