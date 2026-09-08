package org.discordia.notifications.model

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.Id
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

@Entity
@Table(name = "recovery_email_jobs")
class RecoveryEmailJob(
    @field:Id
    @field:Column(name = "source_event_id", nullable = false, columnDefinition = "uuid")
    var sourceEventId: UUID = ZERO_UUID,
    @field:Column(name = "reset_id", nullable = false, unique = true, columnDefinition = "uuid")
    var resetId: UUID = ZERO_UUID,
    @field:Column(name = "user_id", nullable = false, columnDefinition = "uuid")
    var userId: UUID = ZERO_UUID,
    @field:Column(name = "envelope_fingerprint", nullable = false, columnDefinition = "bytea")
    var envelopeFingerprint: ByteArray = ByteArray(32),
    @field:Column(name = "protected_payload", columnDefinition = "bytea")
    var protectedPayload: ByteArray? = null,
    @field:Column(name = "encryption_key_id") var encryptionKeyId: String? = null,
    @field:Column(name = "expires_at", nullable = false) var expiresAt: Instant = Instant.EPOCH,
    @field:Enumerated(EnumType.STRING)
    @field:Column(name = "status", nullable = false, length = 32)
    var status: RecoveryEmailJobStatus = RecoveryEmailJobStatus.pending,
    @field:Column(name = "attempt_count", nullable = false) var attemptCount: Short = 0,
    @field:Column(name = "next_attempt_at", nullable = false)
    var nextAttemptAt: Instant = Instant.EPOCH,
    @field:Column(name = "lease_id", columnDefinition = "uuid") var leaseId: UUID? = null,
    @field:Column(name = "lease_expires_at") var leaseExpiresAt: Instant? = null,
    @field:Column(name = "created_at", nullable = false) var createdAt: Instant = Instant.EPOCH,
    @field:Column(name = "updated_at", nullable = false) var updatedAt: Instant = Instant.EPOCH,
) {
    companion object {
        private val ZERO_UUID: UUID = UUID(0, 0)
    }
}
