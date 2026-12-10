package org.discordia.notifications.persistence

import java.security.MessageDigest
import java.sql.Types
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.UUID
import org.discordia.notifications.application.ClaimedRecoveryEmail
import org.discordia.notifications.application.RecoveryAttemptCompletion
import org.discordia.notifications.application.RecoveryCompletion
import org.discordia.notifications.application.RecoveryEmailRetryPolicy
import org.discordia.notifications.application.RecoveryEmailStore
import org.discordia.notifications.application.RecoveryJobAcceptance
import org.discordia.notifications.application.RecoveryJobClaim
import org.discordia.notifications.application.RecoveryJobConflictException
import org.discordia.notifications.application.RecoveryJobDisposition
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
    override fun accept(event: PasswordRecoveryRequestedEvent): RecoveryJobAcceptance =
        requireNotNull(transactions.execute { acceptInTransaction(event, databaseNow()) })

    /**
     * Performs intake under one explicit transaction so conflict classification sees a stable row.
     */
    private fun acceptInTransaction(
        event: PasswordRecoveryRequestedEvent,
        databaseNow: Instant,
    ): RecoveryJobAcceptance {
        val expired = !event.payload.expiresAt.isAfter(databaseNow)
        val protectedPayload = objectMapper.writeValueAsBytes(event.payload.protectedEnvelope)
        val parameters = intakeParameters(event, databaseNow, protectedPayload, expired)
        if (jdbcTemplate.update(INSERT_JOB_SQL, parameters) == 1) {
            return if (expired) RecoveryJobAcceptance.EXPIRED else RecoveryJobAcceptance.ACCEPTED
        }

        val matches = jdbcTemplate.query(FIND_DUPLICATE_SQL, parameters, ::mapDuplicate)
        if (matches.size == 1 && matches.single().matches(event, fingerprint(event))) {
            return RecoveryJobAcceptance.DUPLICATE
        }
        throw RecoveryJobConflictException("Recovery event or reset ID was reused")
    }

    /** Locks one named job, then claims due work or reclaims its abandoned lease. */
    override fun claim(
        sourceEventId: UUID,
        leaseId: UUID,
        leaseDuration: Duration,
    ): RecoveryJobClaim =
        requireNotNull(
            transactions.execute {
                val job =
                    findJobForUpdate(sourceEventId) ?: return@execute RecoveryJobClaim.Unavailable
                claimLockedJob(job, leaseId, leaseDuration)
            }
        )

    /** Selects one due or abandoned job without waiting for another worker's row lock. */
    override fun claimNext(leaseId: UUID, leaseDuration: Duration): RecoveryJobClaim =
        requireNotNull(
            transactions.execute {
                val job = findNextJobForUpdate() ?: return@execute RecoveryJobClaim.Unavailable
                claimLockedJob(job, leaseId, leaseDuration)
            }
        )

    /** Applies expiry, lease-recovery and attempt-limit rules while the job row is locked. */
    private fun claimLockedJob(
        job: StoredRecoveryJob,
        leaseId: UUID,
        leaseDuration: Duration,
    ): RecoveryJobClaim {
        require(!leaseDuration.isZero && !leaseDuration.isNegative) {
            "Recovery lease duration must be positive"
        }
        val claimedAt = job.databaseNow
        if (job.status == "pending" && job.nextAttemptAt.isAfter(claimedAt)) {
            return RecoveryJobClaim.Unavailable
        }
        if (job.status == "sending") {
            val currentLeaseExpiry = job.leaseExpiresAt ?: return RecoveryJobClaim.Unavailable
            if (currentLeaseExpiry.isAfter(claimedAt)) return RecoveryJobClaim.Unavailable
            completeAbandonedAttempt(job, claimedAt)
        } else if (job.status != "pending") {
            return RecoveryJobClaim.Unavailable
        }
        if (!job.expiresAt.isAfter(claimedAt)) {
            terminalize(job.sourceEventId, RecoveryJobDisposition.EXPIRED, claimedAt)
            return RecoveryJobClaim.Expired
        }
        if (job.attemptCount.toInt() >= RecoveryEmailRetryPolicy.MAX_ATTEMPTS) {
            terminalize(job.sourceEventId, RecoveryJobDisposition.FAILED, claimedAt)
            return RecoveryJobClaim.Exhausted
        }
        return startAttempt(job, claimedAt, leaseId, claimedAt.plus(leaseDuration))
    }

    /** Assigns the next numbered attempt and lease under the already-held job lock. */
    private fun startAttempt(
        job: StoredRecoveryJob,
        claimedAt: Instant,
        leaseId: UUID,
        leaseExpiresAt: Instant,
    ): RecoveryJobClaim {
        val attemptId = UUID.randomUUID()
        val attemptNumber = (job.attemptCount + 1).toShort()
        val parameters =
            claimParameters(
                job.sourceEventId,
                claimedAt,
                leaseId,
                leaseExpiresAt,
                attemptId,
                attemptNumber,
            )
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

    /** Records the outcome ambiguity left by a worker that outlived its lease. */
    private fun completeAbandonedAttempt(job: StoredRecoveryJob, completedAt: Instant) {
        val parameters =
            MapSqlParameterSource()
                .addValue("sourceEventId", job.sourceEventId)
                .addValue("attemptNumber", job.attemptCount)
                .timestamp("completedAt", completedAt)
        check(jdbcTemplate.update(COMPLETE_ABANDONED_ATTEMPT_SQL, parameters) == 1) {
            "Abandoned recovery attempt was not in progress"
        }
    }

    /** Checks request expiry against PostgreSQL time without trusting the worker's clock. */
    override fun isExpired(claim: ClaimedRecoveryEmail): Boolean {
        val parameters =
            MapSqlParameterSource()
                .addValue("sourceEventId", claim.sourceEventId)
                .addValue("attemptNumber", claim.attemptNumber)
                .addValue("leaseId", claim.leaseId)
        return checkNotNull(
            jdbcTemplate
                .query(DELIVERY_EXPIRY_SQL, parameters) { result, _ ->
                    result.getBoolean("expired")
                }
                .singleOrNull()
        ) {
            "Recovery delivery lease is no longer authoritative"
        }
    }

    /** Finalizes one attempt; terminal dispositions also erase its protected payload. */
    override fun complete(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryCompletion,
    ): RecoveryJobDisposition =
        requireNotNull(transactions.execute { completeInTransaction(claim, completion) })

    /** Applies the attempt and resolved job writes under the same authoritative lease lock. */
    private fun completeInTransaction(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryCompletion,
    ): RecoveryJobDisposition {
        val completedAt = completionDatabaseTime(claim)
        val resolved = resolveCompletion(claim, completion, completedAt)
        val parameters = completionParameters(claim, resolved, completedAt)
        check(jdbcTemplate.update(COMPLETE_ATTEMPT_SQL, parameters) == 1) {
            "Recovery delivery attempt was not in progress"
        }
        val jobUpdate =
            if (resolved.job == RecoveryJobDisposition.RETRY) RETRY_JOB_SQL else COMPLETE_JOB_SQL
        check(jdbcTemplate.update(jobUpdate, parameters) == 1) {
            "Recovery email job could not be completed"
        }
        return resolved.job
    }

    /** Locks the matching live lease and returns the transaction's authoritative database time. */
    private fun completionDatabaseTime(claim: ClaimedRecoveryEmail): Instant {
        val parameters =
            MapSqlParameterSource()
                .addValue("sourceEventId", claim.sourceEventId)
                .addValue("attemptNumber", claim.attemptNumber)
                .addValue("leaseId", claim.leaseId)
        return checkNotNull(
            jdbcTemplate
                .query(FIND_COMPLETION_TIME_SQL, parameters) { result, _ ->
                    result.getObject("database_now", OffsetDateTime::class.java).toInstant()
                }
                .singleOrNull()
        ) {
            "Recovery delivery lease is no longer authoritative"
        }
    }

    /** Resolves retry due time and expiry using the same database time as lease ownership. */
    private fun resolveCompletion(
        claim: ClaimedRecoveryEmail,
        completion: RecoveryCompletion,
        databaseNow: Instant,
    ): ResolvedCompletion {
        if (completion.job != RecoveryJobDisposition.RETRY) {
            return ResolvedCompletion(completion.attempt, completion.job, completion.outcomeCode)
        }
        val retryAt = databaseNow.plus(requireNotNull(completion.retryDelay))
        return if (retryAt.isBefore(claim.expiresAt)) {
            ResolvedCompletion(
                completion.attempt,
                RecoveryJobDisposition.RETRY,
                completion.outcomeCode,
                retryAt,
            )
        } else {
            ResolvedCompletion(
                completion.attempt,
                RecoveryJobDisposition.EXPIRED,
                "smtp_retry_after_expiry",
            )
        }
    }

    /** Reads the current job under a row lock that serializes claim and terminal transitions. */
    private fun findJobForUpdate(sourceEventId: UUID): StoredRecoveryJob? =
        jdbcTemplate
            .query(
                FIND_JOB_FOR_UPDATE_SQL,
                MapSqlParameterSource("sourceEventId", sourceEventId),
                ::mapStoredJob,
            )
            .singleOrNull()

    /** Locks one currently actionable row while allowing peer workers to skip held jobs. */
    private fun findNextJobForUpdate(): StoredRecoveryJob? =
        jdbcTemplate
            .query(FIND_NEXT_JOB_FOR_UPDATE_SQL, MapSqlParameterSource(), ::mapStoredJob)
            .singleOrNull()

    /** Maps the durable fields required to decide and create the next attempt. */
    private fun mapStoredJob(result: java.sql.ResultSet, rowNumber: Int): StoredRecoveryJob =
        StoredRecoveryJob(
            sourceEventId = result.getObject("source_event_id", UUID::class.java),
            resetId = result.getObject("reset_id", UUID::class.java),
            userId = result.getObject("user_id", UUID::class.java),
            protectedPayload = result.getBytes("protected_payload"),
            encryptionKeyId = result.getString("encryption_key_id"),
            expiresAt = result.getObject("expires_at", OffsetDateTime::class.java).toInstant(),
            status = result.getString("status"),
            attemptCount = result.getShort("attempt_count"),
            nextAttemptAt =
                result.getObject("next_attempt_at", OffsetDateTime::class.java).toInstant(),
            leaseExpiresAt =
                result.getObject("lease_expires_at", OffsetDateTime::class.java)?.toInstant(),
            databaseNow = result.getObject("database_now", OffsetDateTime::class.java).toInstant(),
        )

    /** Applies a terminal transition and erases protected material under the job lock. */
    private fun terminalize(
        sourceEventId: UUID,
        disposition: RecoveryJobDisposition,
        completedAt: Instant,
    ) {
        val parameters =
            MapSqlParameterSource("sourceEventId", sourceEventId)
                .addValue("jobStatus", jobStatus(disposition))
                .timestamp("completedAt", completedAt)
        check(jdbcTemplate.update(TERMINALIZE_JOB_SQL, parameters) == 1) {
            "Locked recovery job could not be terminalized"
        }
    }

    /** Builds insert and duplicate-classification values without exposing protected data. */
    private fun intakeParameters(
        event: PasswordRecoveryRequestedEvent,
        databaseNow: Instant,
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
            .timestamp("databaseNow", databaseNow)

    /** Creates the values shared by the claim and attempt inserts. */
    private fun claimParameters(
        sourceEventId: UUID,
        claimedAt: Instant,
        leaseId: UUID,
        leaseExpiresAt: Instant,
        attemptId: UUID,
        attemptNumber: Short,
    ): MapSqlParameterSource =
        MapSqlParameterSource()
            .addValue("sourceEventId", sourceEventId)
            .addValue("leaseId", leaseId)
            .addValue("attemptId", attemptId)
            .addValue("attemptNumber", attemptNumber)
            .addValue("previousAttemptNumber", attemptNumber - 1)
            .timestamp("claimedAt", claimedAt)
            .timestamp("leaseExpiresAt", leaseExpiresAt)

    /** Creates values for the paired attempt/job terminal transition. */
    private fun completionParameters(
        claim: ClaimedRecoveryEmail,
        completion: ResolvedCompletion,
        completedAt: Instant,
    ): MapSqlParameterSource =
        MapSqlParameterSource()
            .addValue("sourceEventId", claim.sourceEventId)
            .addValue("attemptId", claim.attemptId)
            .addValue("attemptNumber", claim.attemptNumber)
            .addValue("leaseId", claim.leaseId)
            .addValue("attemptStatus", attemptStatus(completion.attempt))
            .addValue("jobStatus", jobStatus(completion.job))
            .addValue("outcomeCode", completion.outcomeCode)
            .timestamp("nextAttemptAt", completion.nextAttemptAt ?: completedAt)
            .timestamp("completedAt", completedAt)

    /** Reads PostgreSQL time within the current transaction. */
    private fun databaseNow(): Instant =
        requireNotNull(
                jdbcTemplate.queryForObject(
                    "SELECT CURRENT_TIMESTAMP",
                    MapSqlParameterSource(),
                    OffsetDateTime::class.java,
                )
            )
            .toInstant()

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

    /** Maps application attempt outcomes to the fixed schema vocabulary. */
    private fun attemptStatus(completion: RecoveryAttemptCompletion): String =
        when (completion) {
            RecoveryAttemptCompletion.SENT -> "sent"
            RecoveryAttemptCompletion.TRANSIENT_FAILURE -> "transient_failure"
            RecoveryAttemptCompletion.PERMANENT_FAILURE,
            RecoveryAttemptCompletion.EXPIRED -> "permanent_failure"
            RecoveryAttemptCompletion.UNKNOWN -> "unknown"
        }

    /** Maps the application job transition to the fixed schema vocabulary. */
    private fun jobStatus(disposition: RecoveryJobDisposition): String =
        when (disposition) {
            RecoveryJobDisposition.SENT -> "sent"
            RecoveryJobDisposition.FAILED -> "failed"
            RecoveryJobDisposition.EXPIRED -> "expired"
            RecoveryJobDisposition.RETRY -> "pending"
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
        val nextAttemptAt: Instant,
        val leaseExpiresAt: Instant?,
        val databaseNow: Instant,
    )

    private data class ResolvedCompletion(
        val attempt: RecoveryAttemptCompletion,
        val job: RecoveryJobDisposition,
        val outcomeCode: String,
        val nextAttemptAt: Instant? = null,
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
                0, :databaseNow, :databaseNow, :databaseNow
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
                   expires_at, status, attempt_count, next_attempt_at, lease_expires_at,
                   CURRENT_TIMESTAMP AS database_now
            FROM recovery_email_jobs
            WHERE source_event_id = :sourceEventId
            FOR UPDATE
            """
                .trimIndent()

        private val FIND_NEXT_JOB_FOR_UPDATE_SQL =
            """
            SELECT source_event_id, reset_id, user_id, protected_payload, encryption_key_id,
                   expires_at, status, attempt_count, next_attempt_at, lease_expires_at,
                   CURRENT_TIMESTAMP AS database_now
            FROM recovery_email_jobs
            WHERE (status = 'pending' AND next_attempt_at <= CURRENT_TIMESTAMP)
               OR (status = 'sending' AND lease_expires_at <= CURRENT_TIMESTAMP)
            ORDER BY
                CASE WHEN status = 'sending' THEN 0 ELSE 1 END,
                CASE WHEN status = 'sending' THEN lease_expires_at ELSE next_attempt_at END,
                created_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED
            """
                .trimIndent()

        private val CLAIM_JOB_SQL =
            """
            UPDATE recovery_email_jobs
            SET status = 'sending', attempt_count = :attemptNumber, lease_id = :leaseId,
                lease_expires_at = :leaseExpiresAt, updated_at = :claimedAt
            WHERE source_event_id = :sourceEventId
              AND status IN ('pending', 'sending')
              AND attempt_count = :previousAttemptNumber
            """
                .trimIndent()

        private val INSERT_ATTEMPT_SQL =
            """
            INSERT INTO email_delivery_attempts(
                attempt_id, job_id, attempt_number, status, started_at
            ) VALUES (:attemptId, :sourceEventId, :attemptNumber, 'started', :claimedAt)
            """
                .trimIndent()

        private val DELIVERY_EXPIRY_SQL =
            """
            SELECT expires_at <= CURRENT_TIMESTAMP AS expired
            FROM recovery_email_jobs
            WHERE source_event_id = :sourceEventId
              AND status = 'sending'
              AND lease_id = :leaseId
              AND attempt_count = :attemptNumber
              AND lease_expires_at > CURRENT_TIMESTAMP
            """
                .trimIndent()

        private val FIND_COMPLETION_TIME_SQL =
            """
            SELECT CURRENT_TIMESTAMP AS database_now
            FROM recovery_email_jobs
            WHERE source_event_id = :sourceEventId
              AND status = 'sending'
              AND lease_id = :leaseId
              AND attempt_count = :attemptNumber
              AND lease_expires_at > CURRENT_TIMESTAMP
            FOR UPDATE
            """
                .trimIndent()

        private val COMPLETE_ABANDONED_ATTEMPT_SQL =
            """
            UPDATE email_delivery_attempts
            SET status = 'unknown', completed_at = :completedAt,
                outcome_code = 'lease_expired'
            WHERE job_id = :sourceEventId
              AND attempt_number = :attemptNumber
              AND status = 'started'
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

        private val RETRY_JOB_SQL =
            """
            UPDATE recovery_email_jobs
            SET status = 'pending', next_attempt_at = :nextAttemptAt,
                lease_id = NULL, lease_expires_at = NULL, updated_at = :completedAt
            WHERE source_event_id = :sourceEventId AND status = 'sending'
              AND lease_id = :leaseId AND attempt_count = :attemptNumber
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

        private val TERMINALIZE_JOB_SQL =
            """
            UPDATE recovery_email_jobs
            SET status = :jobStatus, protected_payload = NULL, encryption_key_id = NULL,
                lease_id = NULL, lease_expires_at = NULL, updated_at = :completedAt
            WHERE source_event_id = :sourceEventId
              AND status IN ('pending', 'sending')
            """
                .trimIndent()
    }
}

/** Adds a UTC instant using the PostgreSQL timestamptz JDBC representation. */
private fun MapSqlParameterSource.timestamp(name: String, value: Instant): MapSqlParameterSource =
    addValue(name, value.atOffset(ZoneOffset.UTC), Types.TIMESTAMP_WITH_TIMEZONE)
