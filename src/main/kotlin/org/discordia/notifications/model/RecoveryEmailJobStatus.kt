package org.discordia.notifications.model

enum class RecoveryEmailJobStatus {
    pending,
    sending,
    sent,
    expired,
    failed;

    companion object {
        val PENDING: RecoveryEmailJobStatus = pending
        val SENDING: RecoveryEmailJobStatus = sending
        val SENT: RecoveryEmailJobStatus = sent
        val EXPIRED: RecoveryEmailJobStatus = expired
        val FAILED: RecoveryEmailJobStatus = failed
    }
}
