package org.discordia.notifications.model

/** Lifecycle state of a durable password-recovery email job. */
enum class RecoveryEmailJobStatus {
    /** The job is ready or scheduled for processing. */
    pending,

    /** A worker currently holds the job for delivery. */
    sending,

    /** The recovery email was accepted for delivery. */
    sent,

    /** The recovery request expired before delivery completed. */
    expired,

    /** The job ended in a non-recoverable failure. */
    failed;

    /** Uppercase aliases retained for callers that use conventional enum-style names. */
    companion object {
        /** Alias for [pending]. */
        val PENDING: RecoveryEmailJobStatus = pending

        /** Alias for [sending]. */
        val SENDING: RecoveryEmailJobStatus = sending

        /** Alias for [sent]. */
        val SENT: RecoveryEmailJobStatus = sent

        /** Alias for [expired]. */
        val EXPIRED: RecoveryEmailJobStatus = expired

        /** Alias for [failed]. */
        val FAILED: RecoveryEmailJobStatus = failed
    }
}
