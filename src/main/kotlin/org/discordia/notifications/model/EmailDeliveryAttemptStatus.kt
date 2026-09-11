package org.discordia.notifications.model

/** Outcome state of an individual recovery-email delivery attempt. */
enum class EmailDeliveryAttemptStatus {
    /** Delivery work has started but has not completed. */
    started,

    /** The provider accepted the email for delivery. */
    sent,

    /** Delivery failed in a way that may succeed on retry. */
    transient_failure,

    /** Delivery failed in a way that must not be retried. */
    permanent_failure,

    /** The final outcome could not be determined. */
    unknown;

    /** Uppercase aliases retained for callers that use conventional enum-style names. */
    companion object {
        /** Alias for [started]. */
        val STARTED: EmailDeliveryAttemptStatus = started

        /** Alias for [sent]. */
        val SENT: EmailDeliveryAttemptStatus = sent

        /** Alias for [transient_failure]. */
        val TRANSIENT_FAILURE: EmailDeliveryAttemptStatus = transient_failure

        /** Alias for [permanent_failure]. */
        val PERMANENT_FAILURE: EmailDeliveryAttemptStatus = permanent_failure

        /** Alias for [unknown]. */
        val UNKNOWN: EmailDeliveryAttemptStatus = unknown
    }
}
