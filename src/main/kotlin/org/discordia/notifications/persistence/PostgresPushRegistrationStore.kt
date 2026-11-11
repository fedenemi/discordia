package org.discordia.notifications.persistence

import java.util.UUID
import org.discordia.notifications.application.PUSH_MAX_DEVICES_PER_USER
import org.discordia.notifications.application.PushRegistration
import org.discordia.notifications.application.PushRegistrationStore
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.annotation.Transactional

/**
 * Owns the account push switch and the installation-to-account bindings.
 *
 * A registration is a capability to put a notice on someone's screen, so its ownership rules are
 * security rules: a token or installation can belong to only one account, moving it to another
 * account first deletes the old binding together with its pending deliveries (FK cascade), and
 * every binding records the Gateway session that created it so `users.session_revoked.v1` can
 * withdraw it. Session expiry without a revocation event is not observed here; clients also delete
 * their registration before logging out.
 */
@Repository
@Profile("!migration")
class PostgresPushRegistrationStore(private val jdbc: NamedParameterJdbcTemplate) :
    PushRegistrationStore {
    /** An account without a stored choice has push enabled. */
    @Transactional(readOnly = true)
    override fun isEnabled(userId: UUID): Boolean =
        jdbc
            .query(
                "SELECT push_enabled FROM push_settings WHERE user_id = :user",
                MapSqlParameterSource("user", userId),
            ) { row, _ ->
                row.getBoolean("push_enabled")
            }
            .singleOrNull() ?: true

    /**
     * Stores the account-wide choice. Turning push off also deletes every pending delivery of the
     * account in the same transaction, so a notice already queued before the switch is never sent
     * afterwards; the delivery worker re-checks the switch as a second line of defense.
     */
    @Transactional
    override fun setEnabled(userId: UUID, enabled: Boolean) {
        val parameters = MapSqlParameterSource("user", userId).addValue("enabled", enabled)
        jdbc.update(
            """INSERT INTO push_settings(user_id, push_enabled, updated_at)
            VALUES (:user, :enabled, CURRENT_TIMESTAMP)
            ON CONFLICT (user_id) DO UPDATE SET push_enabled = EXCLUDED.push_enabled,
                updated_at = EXCLUDED.updated_at
            WHERE push_settings.push_enabled IS DISTINCT FROM EXCLUDED.push_enabled""",
            parameters,
        )
        if (!enabled) jdbc.update("DELETE FROM push_deliveries WHERE user_id = :user", parameters)
    }

    /**
     * Creates or refreshes one installation binding.
     *
     * Transaction-scoped advisory locks on the installation, token and account (always in that
     * order, so no two registrations can wait on each other in a cycle) serialize concurrent
     * registrations of the same device or account. The unique token constraint is therefore a guard
     * rather than an error path, and the per-account eviction below sees a stable device list.
     * Bindings of the same installation or token to another account are deleted first; a reinstall
     * that produced a new installation ID for the same token replaces the old installation. Finally
     * only the newest [PUSH_MAX_DEVICES_PER_USER] installations of the account survive, which
     * bounds fan-out per event.
     */
    @Transactional
    override fun register(registration: PushRegistration) {
        val parameters =
            MapSqlParameterSource("user", registration.userId)
                .addValue("session", registration.sessionId)
                .addValue("installation", registration.installationId)
                .addValue("platform", registration.platform.wire)
                .addValue("token", registration.token)
                .addValue("limit", PUSH_MAX_DEVICES_PER_USER)
        jdbc.query(LOCK_SQL, parameters) { _, _ -> Unit }
        jdbc.update(
            """DELETE FROM push_devices WHERE (installation_id = :installation OR token = :token)
            AND user_id <> :user""",
            parameters,
        )
        jdbc.update(
            "DELETE FROM push_devices WHERE token = :token AND installation_id <> :installation",
            parameters,
        )
        jdbc.update(UPSERT_SQL, parameters)
        jdbc.update(EVICT_SQL, parameters)
    }

    /** Removes the installation only when it is bound to the caller; anything else is quiet. */
    @Transactional
    override fun unregister(userId: UUID, installationId: UUID) {
        jdbc.update(
            "DELETE FROM push_devices WHERE installation_id = :installation AND user_id = :user",
            MapSqlParameterSource("user", userId).addValue("installation", installationId),
        )
    }

    /** Idempotent: replays and sessions that never registered a device delete nothing. */
    @Transactional
    override fun revokeSession(userId: UUID, sessionId: UUID): Int =
        jdbc.update(
            "DELETE FROM push_devices WHERE session_id = :session AND user_id = :user",
            MapSqlParameterSource("user", userId).addValue("session", sessionId),
        )

    private companion object {
        val LOCK_SQL =
            """SELECT pg_advisory_xact_lock(hashtextextended('push-installation:' || CAST(:installation AS text), 0)),
                pg_advisory_xact_lock(hashtextextended('push-token:' || :token, 0)),
                pg_advisory_xact_lock(hashtextextended('push-user:' || CAST(:user AS text), 0))"""
        val UPSERT_SQL =
            """INSERT INTO push_devices(installation_id, user_id, session_id, platform, token, registered_at)
            VALUES (:installation, :user, :session, :platform, :token, clock_timestamp())
            ON CONFLICT (installation_id) DO UPDATE SET session_id = EXCLUDED.session_id,
                platform = EXCLUDED.platform, token = EXCLUDED.token,
                registered_at = EXCLUDED.registered_at"""
        val EVICT_SQL =
            """DELETE FROM push_devices WHERE installation_id IN (
                SELECT installation_id FROM push_devices WHERE user_id = :user
                ORDER BY registered_at DESC, installation_id DESC OFFSET :limit)"""
    }
}
