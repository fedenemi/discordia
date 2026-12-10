package org.discordia.notifications.application

import java.util.UUID
import org.slf4j.LoggerFactory

/** Trusted Gateway identity and the requested server/channel cutoff. */
data class MarkChannelReadCommand(
    val userId: UUID,
    val serverId: UUID,
    val channelId: UUID,
    val sequence: Long,
)

/** Request sent to Servers for the current caller's channel access. */
data class ChannelAccessRequest(val userId: UUID, val serverId: UUID, val channelId: UUID)

/** Request sent to Communications to confirm the exact viewed sequence. */
data class CommittedChannelSequenceRequest(
    val serverId: UUID,
    val channelId: UUID,
    val sequence: Long,
)

/** Authoritative result returned by Servers for the current caller and channel. */
sealed interface ChannelAccessDecision {
    /** The channel is unknown or inaccessible to the caller. */
    data object Denied : ChannelAccessDecision

    /** The caller currently has access through this exact membership incarnation. */
    data class Allowed(val serverId: UUID, val membershipId: UUID, val accessVersion: Long) :
        ChannelAccessDecision {
        init {
            require(accessVersion > 0) { "access_version must be positive" }
        }
    }
}

/** Authoritative result returned by Communications for a requested channel cutoff. */
sealed interface CommittedChannelSequenceDecision {
    /** The exact requested sequence is committed for the echoed server and channel. */
    data class Committed(val serverId: UUID, val channelId: UUID, val sequence: Long) :
        CommittedChannelSequenceDecision {
        init {
            require(sequence > 0) { "sequence must be positive" }
        }
    }

    /** The sequence is future, uncommitted, deleted, or belongs to another stream. */
    data object Rejected : CommittedChannelSequenceDecision
}

/** Internal persistence result; both values are public idempotent success. */
enum class ChannelReadAdvanceOutcome {
    ADVANCED,
    UNCHANGED,
}

/** Public result containing the mutation classification and stored high-water. */
data class ChannelReadAdvanceResult(
    val outcome: ChannelReadAdvanceOutcome,
    val effectiveReadSequence: Long,
) {
    init {
        require(effectiveReadSequence > 0) { "effective read sequence must be positive" }
    }
}

/** Resolves the caller's current access to a channel through Servers. */
fun interface ChannelAccessDecisionPort {
    fun decide(request: ChannelAccessRequest): ChannelAccessDecision
}

/** Confirms a committed per-channel sequence through Communications. */
fun interface CommittedChannelSequencePort {
    fun confirm(request: CommittedChannelSequenceRequest): CommittedChannelSequenceDecision
}

/** Transactional persistence boundary for a single channel read advancement. */
fun interface ChannelReadStore {
    fun advance(
        userId: UUID,
        serverId: UUID,
        membershipId: UUID,
        channelId: UUID,
        sequence: Long,
    ): ChannelReadAdvanceResult
}

/** Application boundary used by the mark-read transport. */
fun interface MarkChannelReadHandler {
    fun markRead(command: MarkChannelReadCommand): ChannelReadAdvanceResult
}

/** Safe public classification for an authorization denial. */
class ChannelAccessDeniedException : RuntimeException("Channel access denied")

/** Safe public classification for an inaccessible, missing, or deleted channel. */
class ChannelNotFoundException : RuntimeException("Channel not found")

/** Safe public classification for a stale or uncommitted read request. */
class ReadStateConflictException : RuntimeException("Read state conflict")

/** Safe public classification for a local projection that must catch up before writing. */
class ProjectionSynchronizationException : RuntimeException("Projection synchronization failed")

/** Safe public classification for any unusable upstream response or outage. */
class DependencyUnavailableException : RuntimeException {
    constructor(cause: Throwable? = null) : super("Dependency unavailable", cause)
}

/** Coordinates Servers, Communications, and persistence in the required order. */
class MarkChannelReadService(
    private val channelAccess: ChannelAccessDecisionPort,
    private val committedSequence: CommittedChannelSequencePort,
    private val store: ChannelReadStore,
) : MarkChannelReadHandler {
    override fun markRead(command: MarkChannelReadCommand): ChannelReadAdvanceResult {
        require(command.sequence > 0) { "sequence must be positive" }

        val access = callDependency {
            channelAccess.decide(
                ChannelAccessRequest(
                    userId = command.userId,
                    serverId = command.serverId,
                    channelId = command.channelId,
                )
            )
        }
        if (access is ChannelAccessDecision.Denied) {
            throw ChannelAccessDeniedException()
        }

        val allowed = access as ChannelAccessDecision.Allowed
        if (allowed.serverId != command.serverId) {
            throw DependencyUnavailableException(
                IllegalStateException("Servers returned a different server identity")
            )
        }

        val committed = callDependency {
            committedSequence.confirm(
                CommittedChannelSequenceRequest(
                    serverId = allowed.serverId,
                    channelId = command.channelId,
                    sequence = command.sequence,
                )
            )
        }

        if (committed is CommittedChannelSequenceDecision.Rejected) {
            throw ReadStateConflictException()
        }

        val confirmed = committed as CommittedChannelSequenceDecision.Committed
        if (
            confirmed.serverId != allowed.serverId ||
                confirmed.channelId != command.channelId ||
                confirmed.sequence != command.sequence
        ) {
            throw DependencyUnavailableException(
                IllegalStateException("Committed sequence response did not echo the request")
            )
        }

        val persisted = callProjection {
            store.advance(
                userId = command.userId,
                serverId = allowed.serverId,
                membershipId = allowed.membershipId,
                channelId = command.channelId,
                sequence = command.sequence,
            )
        }
        if (persisted.effectiveReadSequence < command.sequence) {
            throw ProjectionSynchronizationException()
        }
        logger.info(
            "Channel read position stored: user_id={} server_id={} channel_id={} outcome={}",
            command.userId,
            allowed.serverId,
            command.channelId,
            persisted.outcome,
        )
        return persisted
    }

    /** Converts adapter failures to the one safe dependency failure exposed by HTTP. */
    private fun <T> callDependency(call: () -> T): T =
        try {
            call()
        } catch (failure: DependencyUnavailableException) {
            throw failure
        } catch (failure: RuntimeException) {
            throw DependencyUnavailableException(failure)
        }

    /** Preserves deliberate domain classifications while scrubbing unexpected store failures. */
    private fun <T> callProjection(call: () -> T): T =
        try {
            call()
        } catch (failure: ChannelNotFoundException) {
            throw failure
        } catch (failure: ReadStateConflictException) {
            throw failure
        } catch (failure: ProjectionSynchronizationException) {
            throw failure
        } catch (failure: DependencyUnavailableException) {
            throw failure
        } catch (failure: RuntimeException) {
            throw DependencyUnavailableException(failure)
        }

    private companion object {
        private val logger = LoggerFactory.getLogger(MarkChannelReadService::class.java)
    }
}
