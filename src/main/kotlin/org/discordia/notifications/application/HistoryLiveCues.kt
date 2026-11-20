package org.discordia.notifications.application

import java.util.UUID

/**
 * Tells connected clients that their notification history gained an entry.
 *
 * The cue carries no entry and no content: a client that receives it reads its history again
 * through the existing endpoint, which applies retention and authorization as usual. The cue is
 * therefore an optimization of freshness, never the record of the notification, and losing one only
 * delays what the next read shows.
 */
fun interface HistoryLiveCues {
    /** Announces new history for these users once the surrounding transaction has committed. */
    fun historyChanged(userIds: Collection<UUID>)

    companion object {
        /** For stores built without a broker, such as storage tests. */
        val NONE = HistoryLiveCues {}
    }
}
