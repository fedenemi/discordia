package org.discordia.notifications.model

enum class EmailDeliveryAttemptStatus {
    started,
    sent,
    transient_failure,
    permanent_failure,
    unknown;

    companion object {
        val STARTED: EmailDeliveryAttemptStatus = started
        val SENT: EmailDeliveryAttemptStatus = sent
        val TRANSIENT_FAILURE: EmailDeliveryAttemptStatus = transient_failure
        val PERMANENT_FAILURE: EmailDeliveryAttemptStatus = permanent_failure
        val UNKNOWN: EmailDeliveryAttemptStatus = unknown
    }
}
