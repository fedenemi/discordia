package org.discordia.notifications.model

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.FetchType
import jakarta.persistence.ForeignKey
import jakarta.persistence.Id
import jakarta.persistence.JoinColumn
import jakarta.persistence.ManyToOne
import jakarta.persistence.Table
import jakarta.persistence.UniqueConstraint
import java.time.Instant
import java.util.UUID

/**
 * Auditable record of one attempt to deliver a recovery email.
 *
 * @property attemptId globally unique attempt identifier.
 * @property job recovery-email job to which the attempt belongs.
 * @property attemptNumber one-based attempt number within the job.
 * @property status current delivery-attempt result.
 * @property startedAt instant at which delivery began.
 * @property completedAt instant at which delivery finished, when terminal.
 * @property outcomeCode bounded provider or application outcome code, when available.
 */
@Entity
@Table(
    name = "email_delivery_attempts",
    uniqueConstraints =
        [
            UniqueConstraint(
                name = "uq_email_delivery_attempts_job_attempt",
                columnNames = ["job_id", "attempt_number"],
            )
        ],
)
class EmailDeliveryAttempt(
    @field:Id
    @field:Column(name = "attempt_id", nullable = false, columnDefinition = "uuid")
    var attemptId: UUID = ZERO_UUID,
    @field:ManyToOne(fetch = FetchType.LAZY, optional = false)
    @field:JoinColumn(
        name = "job_id",
        referencedColumnName = "source_event_id",
        nullable = false,
        foreignKey = ForeignKey(name = "fk_email_delivery_attempts_job"),
    )
    var job: RecoveryEmailJob? = null,
    @field:Column(name = "attempt_number", nullable = false) var attemptNumber: Short = 1,
    @field:Enumerated(EnumType.STRING)
    @field:Column(name = "status", nullable = false, length = 32)
    var status: EmailDeliveryAttemptStatus = EmailDeliveryAttemptStatus.started,
    @field:Column(name = "started_at", nullable = false) var startedAt: Instant = Instant.EPOCH,
    @field:Column(name = "completed_at") var completedAt: Instant? = null,
    @field:Column(name = "outcome_code", length = 64) var outcomeCode: String? = null,
) {
    companion object {
        /** Placeholder required by JPA's no-argument construction path. */
        private val ZERO_UUID: UUID = UUID(0, 0)
    }
}
