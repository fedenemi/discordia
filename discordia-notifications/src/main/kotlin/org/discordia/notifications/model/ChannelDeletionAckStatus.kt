package org.discordia.notifications.model

/** Publication lifecycle of a channel-state deletion acknowledgement. */
enum class ChannelDeletionAckStatus {
    /** The acknowledgement is waiting to be published. */
    pending,

    /** The acknowledgement was published successfully. */
    published,

    /** Publication failed and requires operational handling. */
    failed;

    /** Uppercase aliases retained for callers that use conventional enum-style names. */
    companion object {
        /** Alias for [pending]. */
        val PENDING: ChannelDeletionAckStatus = pending

        /** Alias for [published]. */
        val PUBLISHED: ChannelDeletionAckStatus = published

        /** Alias for [failed]. */
        val FAILED: ChannelDeletionAckStatus = failed
    }
}
