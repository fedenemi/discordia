package org.discordia.notifications.persistence

import java.security.MessageDigest
import java.sql.Types
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.ClaimedRecoveryEmail
import org.discordia.notifications.application.RecoveryAttemptCompletion
import org.discordia.notifications.application.RecoveryEmailStore
import org.discordia.notifications.application.RecoveryJobAcceptance
import org.discordia.notifications.application.RecoveryJobClaim
import org.discordia.notifications.application.RecoveryJobConflictException
import org.discordia.notifications.contract.PasswordRecoveryRequestedEvent
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.stereotype.Repository
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import tools.jackson.databind.ObjectMapper

/** PostgreSQL recovery store whose short transactions never contain SMTP or decryption work. */
@Repository
@Profile("!migration")
class PostgresRecoveryEmailStore(
    private val jdbcTemplate: NamedParameterJdbcTemplate,
    private val objectMapper: ObjectMapper,
    transactionManager: PlatformTransactionManager,
) : RecoveryEmailStore {
    private val transactions = TransactionTemplate(transactionManager)

    /**
     * Inserts immutable protected work and rejects event-ID or reset-ID reuse with changed data.
     */
    override fun accept(
        event: PasswordRecoveryRequestedEvent,
        receivedAt: Instant,
    ): RecoveryJobAcceptance =
        requireNotNull(transactions.execute { acceptInTransaction(event, receivedAt) })

    /**
     * Performs intake under one explicit transaction so conflict classification sees a stable row.
     */
    private fun acceptInTransaction(
        event: PasswordRecoveryRequestedEvent,
        receivedAt: Instant,
    ): RecoveryJobAcceptance {
        val expired = !event.payload.expiresAt.isAfter(receivedAt)
        val protectedPayload = objectMapper.writeValueAsBytes(event.payload.protectedEnvelope)
        val parameters = intakeParameters(event, receivedAt, protectedPayload, expired)
        if (jdbcTemplate.update(INSERT_JOB_SQL, parameters) == 1) {
            return if (expired) RecoveryJobAcceptance.EXPIRED else RecoveryJobAcceptance.ACCEPTED
        }

        val matches = jdbcTemplate.query(FIND_DUPLICATE_SQL, parameters, ::mapDuplicate)
        if (matches.size == 1 && matches.single().matches(event, fingerprint(event))) {
            return RecoveryJobAcceptance.DUPLICATE
        }
        throw RecoveryJobConflictException("Recovery event or reset ID was reused")
    }

    /** Locks one pending job, expires it or atomically creates its sole DIS-115 attempt. */
    override fun claim(
        sourceEventId: UUID,
        claimedAt: Instant,
        leaseId: UUID,
        leaseExpiresAt: Instant,
    ): RecoveryJobClaim =
        requireNotNull(
            transactions.execute {
                claimInTransaction(sourceEventId, claimedAt, leaseId, leaseExpiresAt)
            }
        )

    /** Performs the lock, expiry decision, lease allocation, and attempt insert atomically. */
    private fun claimInTransaction(
        sourceEventId: UUID,
        claimedAt: Instant,
        leaseId: UUID,
        leaseExpiresAt: Instant,
    ): RecoveryJobClaim {
        val job = findJobForUpdate(sourceEventId) ?: return RecoveryJobClaim.Unavailable
        if (job.status != "pending") return RecoveryJobClaim.Unavailable
        if (!job.expiresAt.isAfter(claimedAt)) {
            expire(job.sourceEventId, claimedAt)
            return RecoveryJobClaim.Expired
        }
        if (job.attemptCount != 0.toShort()) return RecoveryJobClaim.Unavailable

        val attemptId = UUID.randomUUID()
        val attemptNumber: Short = 1
        val parameters =
            claimParameters(job.sourceEventId, claimedAt, leaseId, leaseExpiresAt, attemptId)
        check(jdbcTemplate.update(CLAIM_JOB_SQL, parameters) == 1) {
            "Locked recovery job could not be claimed"
        }
        check(jdbcTemplate.update(INSERT_ATTEMPT_SQL, parameters) == 1) {
            "Recovery delivery attempt could not be created"
        }

        val protectedPayload = requireNotNull(job.protectedPayload) { "Pending job has no payload" }
        val protectedEnvelope =
            objectMapper.readValue(protectedPayload, ProtectedRecoveryEnvelope::class.java)
        check(job.encryptionKeyId == protectedEnvelope.keyId) {
            "Stored recovery envelope key does not match its indexed key"
        }
        return RecoveryJobClaim.Claimed(
            ClaimedRecoveryEmail(
                sourceEventId = job.sourceEventId,
                userId = job.userId,
                resetId = job.resetId,
                expiresAt = job.expiresAt,
                protectedEnvelope = protectedEnvelope,
                attemptId = attemptId,
                attemptNumber = attemptNumber,
                leaseId = leaseId,
            )
        )
    }

    /** Completes one attempt and erases its protected payload under the matching worker lease. */
    override fun complete(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryAttemptCompletion,
        outcomeCode: String,
        completedAt: Instant,
    ) {
        requireNotNull(
            transactions.execute {
                completeInTransaction(claim, completion, outcomeCode, completedAt)
                true
            }
        )
    }

    /** Applies the attempt and job terminal writes under the same authoritative lease lock. */
    private fun completeInTransaction(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryAttemptCompletion,
        outcomeCode: String,
        completedAt: Instant,
    ) {
        require(outcomeCode.length in 1..64) { "Recovery outcome code length is invalid" }
        val terminal = terminalState(completion)
        val parameters = completionParameters(claim, terminal, outcomeCode, completedAt)
        check(
            jdbcTemplate.queryForObject(OWNS_LEASE_SQL, parameters, Boolean::class.java) == true
        ) {
            "Recovery delivery lease is no longer authoritative"
        }
        check(jdbcTemplate.update(COMPLETE_ATTEMPT_SQL, parameters) == 1) {
            "Recovery delivery attempt was not in progress"
        }
        check(jdbcTemplate.update(COMPLETE_JOB_SQL, parameters) == 1) {
            "Recovery email job could not be completed"
        }
    }

    /** Reads the current job under a row lock that serializes claim and terminal transitions. */
    private fun findJobForUpdate(sourceEventId: UUID): StoredRecoveryJob? =
        jdbcTemplate
            .query(
                FIND_JOB_FOR_UPDATE_SQL,
                MapSqlParameterSource("sourceEventId", sourceEventId),
            ) { result, _ ->
                StoredRecoveryJob(
                    sourceEventId = result.getObject("source_event_id", UUID::class.java),
                    resetId = result.getObject("reset_id", UUID::class.java),
                    userId = result.getObject("user_id", UUID::class.java),
                    protectedPayload = result.getBytes("protected_payload"),
                    encryptionKeyId = result.getString("encryption_key_id"),
                    expiresAt =
                        result.getObject("expires_at", OffsetDateTime::class.java).toInstant(),
                    status = result.getString("status"),
                    attemptCount = result.getShort("attempt_count"),
                )
            }
            .singleOrNull()

    /** Applies the terminal expiry transition without creating a delivery attempt. */
    private fun expire(sourceEventId: UUID, expiredAt: Instant) {
        val parameters =
            MapSqlParameterSource("sourceEventId", sourceEventId).timestamp("updatedAt", expiredAt)
        check(jdbcTemplate.update(EXPIRE_JOB_SQL, parameters) == 1) {
            "Locked recovery job could not be expired"
        }
    }

    /** Builds insert and duplicate-classification values without exposing protected data. */
    private fun intakeParameters(
        event: PasswordRecoveryRequestedEvent,
        receivedAt: Instant,
        protectedPayload: ByteArray,
        expired: Boolean,
    ): MapSqlParameterSource =
        MapSqlParameterSource()
            .addValue("sourceEventId", event.id)
            .addValue("resetId", event.payload.resetId)
            .addValue("userId", event.payload.userId)
            .addValue("fingerprint", fingerprint(event), Types.BINARY)
            .addValue("protectedPayload", if (expired) null else protectedPayload, Types.BINARY)
            .addValue(
                "encryptionKeyId",
                if (expired) null else event.payload.protectedEnvelope.keyId,
            )
            .timestamp("expiresAt", event.payload.expiresAt)
            .addValue("status", if (expired) "expired" else "pending")
            .timestamp("receivedAt", receivedAt)

    /** Creates the values shared by the claim and attempt inserts. */
    private fun claimParameters(
        sourceEventId: UUID,
        claimedAt: Instant,
        leaseId: UUID,
        leaseExpiresAt: Instant,
        attemptId: UUID,
    ): MapSqlParameterSource =
        MapSqlParameterSource()
            .addValue("sourceEventId", sourceEventId)
            .addValue("leaseId", leaseId)
            .addValue("attemptId", attemptId)
            .addValue("attemptNumber", 1)
            .timestamp("claimedAt", claimedAt)
            .timestamp("leaseExpiresAt", leaseExpiresAt)

    /** Creates values for the paired attempt/job terminal transition. */
    private fun completionParameters(
        claim: ClaimedRecoveryEmail,
        terminal: TerminalState,
        outcomeCode: String,
        completedAt: Instant,
    ): MapSqlParameterSource =
        MapSqlParameterSource()
            .addValue("sourceEventId", claim.sourceEventId)
            .addValue("attemptId", claim.attemptId)
            .addValue("attemptNumber", claim.attemptNumber)
            .addValue("leaseId", claim.leaseId)
            .addValue("attemptStatus", terminal.attemptStatus)
            .addValue("jobStatus", terminal.jobStatus)
            .addValue("outcomeCode", outcomeCode)
            .timestamp("completedAt", completedAt)

    /** Computes the immutable event fingerprint used for semantic duplicate comparison. */
    private fun fingerprint(event: PasswordRecoveryRequestedEvent): ByteArray =
        MessageDigest.getInstance("SHA-256").digest(objectMapper.writeValueAsBytes(event))

    private fun mapDuplicate(result: java.sql.ResultSet, rowNumber: Int): StoredDuplicate =
        StoredDuplicate(
            sourceEventId = result.getObject("source_event_id", UUID::class.java),
            resetId = result.getObject("reset_id", UUID::class.java),
            userId = result.getObject("user_id", UUID::class.java),
            expiresAt = result.getObject("expires_at", OffsetDateTime::class.java).toInstant(),
            fingerprint = result.getBytes("envelope_fingerprint"),
        )

    private fun terminalState(completion: RecoveryAttemptCompletion): TerminalState =
        when (completion) {
            RecoveryAttemptCompletion.SENT -> TerminalState("sent", "sent")
            RecoveryAttemptCompletion.PERMANENT_FAILURE ->
                TerminalState("permanent_failure", "failed")
            RecoveryAttemptCompletion.EXPIRED -> TerminalState("permanent_failure", "expired")
            RecoveryAttemptCompletion.UNKNOWN -> TerminalState("unknown", "failed")
        }

    private data class StoredRecoveryJob(
        val sourceEventId: UUID,
        val resetId: UUID,
        val userId: UUID,
        val protectedPayload: ByteArray?,
        val encryptionKeyId: String?,
        val expiresAt: Instant,
        val status: String,
        val attemptCount: Short,
    )

    private data class StoredDuplicate(
        val sourceEventId: UUID,
        val resetId: UUID,
        val userId: UUID,
        val expiresAt: Instant,
        val fingerprint: ByteArray,
    ) {
        fun matches(
            event: PasswordRecoveryRequestedEvent,
            expectedFingerprint: ByteArray,
        ): Boolean =
            sourceEventId == event.id &&
                resetId == event.payload.resetId &&
                userId == event.payload.userId &&
                expiresAt == event.payload.expiresAt &&
                MessageDigest.isEqual(fingerprint, expectedFingerprint)
    }

    private data class TerminalState(val attemptStatus: String, val jobStatus: String)

    private companion object {
        private val INSERT_JOB_SQL =
            """
            INSERT INTO recovery_email_jobs(
                source_event_id, reset_id, user_id, envelope_fingerprint,
                protected_payload, encryption_key_id, expires_at, status,
                attempt_count, next_attempt_at, created_at, updated_at
            ) VALUES (
                :sourceEventId, :resetId, :userId, :fingerprint,
                :protectedPayload, :encryptionKeyId, :expiresAt, :status,
                0, :receivedAt, :receivedAt, :receivedAt
            )
            ON CONFLICT DO NOTHING
            """
                .trimIndent()

        private val FIND_DUPLICATE_SQL =
            """
            SELECT source_event_id, reset_id, user_id, expires_at, envelope_fingerprint
            FROM recovery_email_jobs
            WHERE source_event_id = :sourceEventId OR reset_id = :resetId
            FOR UPDATE
            """
                .trimIndent()

        private val FIND_JOB_FOR_UPDATE_SQL =
            """
            SELECT source_event_id, reset_id, user_id, protected_payload, encryption_key_id,
                   expires_at, status, attempt_count
            FROM recovery_email_jobs
            WHERE source_event_id = :sourceEventId
            FOR UPDATE
            """
                .trimIndent()

        private val EXPIRE_JOB_SQL =
            """
            UPDATE recovery_email_jobs
            SET status = 'expired', protected_payload = NULL, encryption_key_id = NULL,
                updated_at = :updatedAt
            WHERE source_event_id = :sourceEventId AND status = 'pending'
            """
                .trimIndent()

        private val CLAIM_JOB_SQL =
            """
            UPDATE recovery_email_jobs
            SET status = 'sending', attempt_count = 1, lease_id = :leaseId,
                lease_expires_at = :leaseExpiresAt, updated_at = :claimedAt
            WHERE source_event_id = :sourceEventId AND status = 'pending' AND attempt_count = 0
            """
                .trimIndent()

        private val INSERT_ATTEMPT_SQL =
            """
            INSERT INTO email_delivery_attempts(
                attempt_id, job_id, attempt_number, status, started_at
            ) VALUES (:attemptId, :sourceEventId, :attemptNumber, 'started', :claimedAt)
            """
                .trimIndent()

        private val OWNS_LEASE_SQL =
            """
            SELECT EXISTS(
                SELECT 1
                FROM recovery_email_jobs
                WHERE source_event_id = :sourceEventId
                  AND status = 'sending'
                  AND lease_id = :leaseId
                  AND attempt_count = :attemptNumber
                FOR UPDATE
            )
            """
                .trimIndent()

        private val COMPLETE_ATTEMPT_SQL =
            """
            UPDATE email_delivery_attempts
            SET status = :attemptStatus, completed_at = :completedAt,
                outcome_code = :outcomeCode
            WHERE attempt_id = :attemptId AND job_id = :sourceEventId
              AND attempt_number = :attemptNumber AND status = 'started'
            """
                .trimIndent()

        private val COMPLETE_JOB_SQL =
            """
            UPDATE recovery_email_jobs
            SET status = :jobStatus, protected_payload = NULL, encryption_key_id = NULL,
                lease_id = NULL, lease_expires_at = NULL, updated_at = :completedAt
            WHERE source_event_id = :sourceEventId AND status = 'sending'
              AND lease_id = :leaseId AND attempt_count = :attemptNumber
            """
                .trimIndent()
    }
}

/** Adds a UTC instant using the PostgreSQL timestamptz JDBC representation. */
private fun MapSqlParameterSource.timestamp(name: String, value: Instant): MapSqlParameterSource =
    addValue(name, value.atOffset(ZoneOffset.UTC), Types.TIMESTAMP_WITH_TIMEZONE)
