package org.discordia.notifications.persistence

import java.sql.Types
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.MembershipStateConflictException
import org.discordia.notifications.application.MembershipStore
import org.discordia.notifications.application.MembershipUpdateOutcome
import org.discordia.notifications.application.UnreadPublicationScope
import org.discordia.notifications.application.UnreadPublicationStore
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Transactional

/**
 * PostgreSQL implementation of [MembershipStore].
 *
 * Events are serialized by server/user identity and membership ID. Access versions order state
 * changes, while removals and newer incarnations fence stale scopes and delete their channel reads.
 * Only an applied event records a user-scoped invalidation, in the same transaction, so duplicate
 * and obsolete deliveries stay quiet and capacity failure cannot commit a membership change alone.
 */
@Repository
@Profile("!migration")
class PostgresMembershipStore(
    private val jdbc: NamedParameterJdbcTemplate,
    private val unreadPublications: UnreadPublicationStore? = null,
) : MembershipStore {
    /**
     * Applies one membership state transition while fencing stale incarnations and their reads.
     *
     * The application service normally supplies the transaction. Keeping the transaction boundary
     * here as well makes this persistence boundary safe for administrative or integration callers.
     *
     * @return [MembershipUpdateOutcome.APPLIED] when state changed, or
     *   [MembershipUpdateOutcome.UNCHANGED] for a stale or duplicate event.
     * @throws IllegalArgumentException when [accessVersion] is not positive.
     * @throws MembershipStateConflictException when identity ownership, incarnation lifecycle, or
     *   equal-version state conflicts with the event.
     */
    @Transactional
    override fun apply(
        serverId: UUID,
        userId: UUID,
        membershipId: UUID,
        present: Boolean,
        accessVersion: Long,
        changedAt: Instant,
    ): MembershipUpdateOutcome {
        require(accessVersion > 0) { "access_version must be positive" }

        val postgresChangedAt = changedAt.toPostgresTimestampPrecision()
        val parameters =
            parameters(serverId, userId, membershipId, present, accessVersion, postgresChangedAt)
        if (jdbc.lockServerAndCheckDeleted(serverId)) {
            return MembershipUpdateOutcome.UNCHANGED
        }
        lockProjection(parameters)

        val existing = findByMembershipId(parameters)
        if (existing != null && (existing.serverId != serverId || existing.userId != userId)) {
            throw MembershipStateConflictException(
                "Membership $membershipId belongs to another server or user"
            )
        }

        val scopes = findByServerAndUser(parameters)
        val highestVersion = scopes.maxOfOrNull { it.accessVersion }

        when {
            highestVersion != null && accessVersion < highestVersion ->
                return MembershipUpdateOutcome.UNCHANGED
            highestVersion != null && accessVersion == highestVersion ->
                return classifyEqualVersion(scopes, membershipId, present, postgresChangedAt)
        }

        if (existing != null) {
            if (!existing.active && present) {
                throw MembershipStateConflictException(
                    "Inactive membership $membershipId cannot be reactivated"
                )
            }

            jdbc.update(UPDATE_SCOPE_SQL, parameters)
            if (!present) {
                deleteReads(listOf(membershipId), serverId)
            }
            recordPublication(serverId, userId, membershipId)
            return MembershipUpdateOutcome.APPLIED
        }

        val olderActiveMemberships =
            scopes.filter { it.active && it.accessVersion < accessVersion }.map { it.membershipId }
        if (olderActiveMemberships.isNotEmpty()) {
            jdbc.update(FENCE_OLDER_SCOPES_SQL, parameters)
            deleteReads(olderActiveMemberships, serverId)
        }

        jdbc.update(INSERT_SCOPE_SQL, parameters)
        recordPublication(serverId, userId, membershipId)
        return MembershipUpdateOutcome.APPLIED
    }

    /** Adds only the trusted identity and membership incarnation to the coalescing scope. */
    private fun recordPublication(serverId: UUID, userId: UUID, membershipId: UUID) {
        unreadPublications?.record(
            UnreadPublicationScope(
                change = "membership",
                serverId = serverId,
                recipientUserId = userId,
                membershipId = membershipId,
            )
        )
    }

    /** Rounds an event timestamp the same way PostgreSQL/PGJDBC stores timestamptz values. */
    private fun Instant.toPostgresTimestampPrecision(): Instant {
        val roundedMicros = ((nano + NANOS_PER_MICROSECOND / 2) / NANOS_PER_MICROSECOND)
        return if (roundedMicros == MICROS_PER_SECOND) {
            Instant.ofEpochSecond(epochSecond + 1)
        } else {
            Instant.ofEpochSecond(epochSecond, roundedMicros.toLong() * NANOS_PER_MICROSECOND)
        }
    }

    /** Acquires the identity and membership-incarnation locks before reading projection state. */
    private fun lockProjection(parameters: MapSqlParameterSource) {
        jdbc.query(IDENTITY_LOCK_SQL, parameters) { _, _ -> Unit }
        jdbc.query(MEMBERSHIP_ID_LOCK_SQL, parameters) { _, _ -> Unit }
    }

    /** Classifies an event whose version equals the projection high-water mark. */
    private fun classifyEqualVersion(
        scopes: List<ScopeState>,
        membershipId: UUID,
        present: Boolean,
        changedAt: Instant,
    ): MembershipUpdateOutcome {
        val highestVersion = scopes.maxOf { it.accessVersion }
        val matchingScopes = scopes.filter { scope ->
            scope.accessVersion == highestVersion &&
                scope.membershipId == membershipId &&
                scope.active == present &&
                scope.changedAt == changedAt
        }
        if (matchingScopes.size == 1 && scopes.count { it.accessVersion == highestVersion } == 1) {
            return MembershipUpdateOutcome.UNCHANGED
        }

        throw MembershipStateConflictException(
            "Conflicting membership event at access version $highestVersion"
        )
    }

    private fun findByMembershipId(parameters: MapSqlParameterSource): ScopeState? =
        jdbc
            .query(SCOPE_BY_MEMBERSHIP_SQL, parameters) { result, _ -> mapScope(result) }
            .singleOrNull()

    private fun findByServerAndUser(parameters: MapSqlParameterSource): List<ScopeState> =
        jdbc.query(SCOPES_BY_IDENTITY_SQL, parameters) { result, _ -> mapScope(result) }

    private fun mapScope(result: java.sql.ResultSet): ScopeState =
        ScopeState(
            membershipId = result.getObject("membership_id", UUID::class.java),
            serverId = result.getObject("server_id", UUID::class.java),
            userId = result.getObject("user_id", UUID::class.java),
            accessVersion = result.getLong("access_version"),
            active = result.getBoolean("is_active"),
            changedAt = result.getObject("changed_at", OffsetDateTime::class.java).toInstant(),
        )

    /**
     * Remove read progress, mention high-waters and preference overrides together; inactive scopes
     * fence later replay.
     */
    private fun deleteReads(membershipIds: List<UUID>, serverId: UUID) {
        if (membershipIds.isEmpty()) return

        jdbc.update(
            "DELETE FROM channel_mentions WHERE server_id = :serverId AND membership_id IN (:membershipIds)",
            MapSqlParameterSource()
                .addValue("serverId", serverId)
                .addValue("membershipIds", membershipIds),
        )
        jdbc.update(
            "DELETE FROM notification_preferences WHERE server_id=:serverId AND membership_id IN (:membershipIds)",
            MapSqlParameterSource("serverId", serverId).addValue("membershipIds", membershipIds),
        )
        jdbc.update(
            DELETE_READS_SQL,
            MapSqlParameterSource()
                .addValue("serverId", serverId)
                .addValue("membershipIds", membershipIds),
        )
    }

    private fun parameters(
        serverId: UUID,
        userId: UUID,
        membershipId: UUID,
        present: Boolean,
        accessVersion: Long,
        changedAt: Instant,
    ): MapSqlParameterSource =
        MapSqlParameterSource()
            .addValue("serverId", serverId)
            .addValue("userId", userId)
            .addValue("membershipId", membershipId)
            .addValue("present", present)
            .addValue("accessVersion", accessVersion)
            .addValue(
                "changedAt",
                changedAt.atOffset(ZoneOffset.UTC),
                Types.TIMESTAMP_WITH_TIMEZONE,
            )

    private data class ScopeState(
        val membershipId: UUID,
        val serverId: UUID,
        val userId: UUID,
        val accessVersion: Long,
        val active: Boolean,
        val changedAt: Instant,
    )

    private companion object {
        private const val NANOS_PER_MICROSECOND = 1_000
        private const val MICROS_PER_SECOND = 1_000_000

        /**
         * Serializes all events for one server/user and also prevents concurrent membership-ID
         * reuse from racing between the ownership check and insert.
         */
        private val IDENTITY_LOCK_SQL =
            """
            SELECT pg_advisory_xact_lock(
                hashtextextended(CAST(:serverId AS text) || ':' || CAST(:userId AS text), 0)
            )
            """
                .trimIndent()

        private val MEMBERSHIP_ID_LOCK_SQL =
            """
            SELECT pg_advisory_xact_lock(
                hashtextextended(CAST(:membershipId AS text), 1)
            )
            """
                .trimIndent()

        private val SCOPE_BY_MEMBERSHIP_SQL =
            """
            SELECT membership_id, server_id, user_id, access_version, is_active, changed_at
            FROM membership_read_scopes
            WHERE membership_id = :membershipId
            FOR UPDATE
            """
                .trimIndent()

        private val SCOPES_BY_IDENTITY_SQL =
            """
            SELECT membership_id, server_id, user_id, access_version, is_active, changed_at
            FROM membership_read_scopes
            WHERE server_id = :serverId
              AND user_id = :userId
            ORDER BY access_version DESC, membership_id
            FOR UPDATE
            """
                .trimIndent()

        private val INSERT_SCOPE_SQL =
            """
            INSERT INTO membership_read_scopes(
                membership_id, server_id, user_id, access_version, is_active, changed_at, removed_at
            )
            VALUES (
                :membershipId, :serverId, :userId, :accessVersion, :present, :changedAt,
                CASE WHEN :present THEN NULL ELSE :changedAt END
            )
            """
                .trimIndent()

        private val UPDATE_SCOPE_SQL =
            """
            UPDATE membership_read_scopes
            SET access_version = :accessVersion,
                is_active = :present,
                changed_at = :changedAt,
                removed_at = CASE WHEN :present THEN NULL ELSE :changedAt END
            WHERE membership_id = :membershipId
            """
                .trimIndent()

        private val FENCE_OLDER_SCOPES_SQL =
            """
            UPDATE membership_read_scopes
            SET is_active = false,
                changed_at = :changedAt,
                removed_at = :changedAt
            WHERE server_id = :serverId
              AND user_id = :userId
              AND membership_id <> :membershipId
              AND is_active
              AND access_version < :accessVersion
            """
                .trimIndent()

        private val DELETE_READS_SQL =
            """
            DELETE FROM channel_reads
            WHERE server_id = :serverId
              AND membership_id IN (:membershipIds)
            """
                .trimIndent()
    }
}
