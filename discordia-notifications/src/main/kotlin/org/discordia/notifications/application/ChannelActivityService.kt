package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import org.discordia.notifications.contract.MessageCreatedEvent
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

/** Result of applying a message event to a channel's activity high-water mark. */
enum class ChannelActivityUpdateOutcome {
    /** A new channel-activity row was created. */
    INSERTED,

    /** An existing row advanced to a greater message sequence. */
    ADVANCED,

    /** The event was stale, duplicated, or otherwise required no state change. */
    UNCHANGED,
}

/** Persistence boundary for atomically recording channel activity. */
fun interface ChannelActivityStore {
    /**
     * Records a channel's latest observed message when [sequence] advances its high-water mark.
     *
     * @param serverId server asserted to own the channel.
     * @param channelId channel whose activity is being recorded.
     * @param sequence positive, monotonically increasing message sequence.
     * @param latestMessageAt creation time of the message at [sequence].
     * @return how the persisted high-water mark changed.
     * @throws ChannelServerConflictException if [channelId] is already associated with another
     *   server.
     */
    fun record(
        serverId: UUID,
        channelId: UUID,
        sequence: Long,
        latestMessageAt: Instant,
    ): ChannelActivityUpdateOutcome
}

/** Application boundary for processing message-created events. */
fun interface ChannelActivityHandler {
    /** Applies [event] to the notification service's channel-activity state. */
    fun handle(event: MessageCreatedEvent): ChannelActivityUpdateOutcome
}

/** Indicates that an existing channel-activity row belongs to a different server. */
class ChannelServerConflictException(message: String) : RuntimeException(message)

/** Indicates a channel-activity failure that retries cannot resolve. */
class PermanentChannelActivityException(message: String, cause: Throwable) :
    RuntimeException(message, cause)

/** Transactional application service that projects message events into channel activity. */
@Service
@Profile("!migration")
class ChannelActivityService(private val store: ChannelActivityStore) : ChannelActivityHandler {
    /**
     * Records the message carried by [event].
     *
     * @return the persistence outcome for the channel high-water mark.
     * @throws PermanentChannelActivityException when the channel is owned by another server.
     */
    @Transactional
    override fun handle(event: MessageCreatedEvent): ChannelActivityUpdateOutcome {
        val payload = event.payload
        return try {
            store.record(
                serverId = payload.serverId,
                channelId = payload.channelId,
                sequence = payload.sequence,
                latestMessageAt = payload.createdAt,
            )
        } catch (conflict: ChannelServerConflictException) {
            throw PermanentChannelActivityException(
                "Channel activity belongs to a different server",
                conflict,
            )
        }
    }
}
