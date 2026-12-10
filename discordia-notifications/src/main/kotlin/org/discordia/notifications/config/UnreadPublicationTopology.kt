package org.discordia.notifications.config

/** Stable broker resource names for the additive unread publication contract. */
object UnreadPublicationTopology {
    /** Durable exchange consumed by Communications projections. */
    const val EXCHANGE = "discordia.notifications.unread"

    /** Versioned changed-scope publication key. */
    const val CHANGED_ROUTING_KEY = "notifications.unread.changed.v1"

    /** Versioned source-checkpoint publication key. */
    const val CHECKPOINT_ROUTING_KEY = "notifications.unread.checkpoint.v1"
}
