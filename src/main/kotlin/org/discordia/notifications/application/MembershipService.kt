package org.discordia.notifications.application

import java.time.Instant
import java.util.UUID
import org.discordia.notifications.contract.MembershipChangedEvent
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

/** Result of applying a membership event to notification read eligibility. */
enum class MembershipUpdateOutcome {
    /** The persisted membership scope or its related channel reads changed. */
    APPLIED,

    /** The event was stale or duplicated and required no state change. */
    UNCHANGED,
}

/** Persistence boundary for atomically applying membership eligibility changes. */
fun interface MembershipStore {
    /**
     * Applies the latest membership state for one server and user.
     *
     * @param serverId server whose membership changed.
     * @param userId user represented by the membership.
     * @param membershipId identifier of this membership incarnation.
     * @param present whether this membership is active.
     * @param accessVersion positive, monotonically increasing access-state version.
     * @param changedAt time at which the source membership changed.
     * @return whether persistent notification state changed.
     * @throws IllegalArgumentException when [accessVersion] is not positive.
     * @throws MembershipStateConflictException when the event conflicts with persisted identity or
     *   ordering state.
     */
    fun apply(
        serverId: UUID,
        userId: UUID,
        membershipId: UUID,
        present: Boolean,
        accessVersion: Long,
        changedAt: Instant,
    ): MembershipUpdateOutcome
}

/** Application boundary for processing membership-changed events. */
fun interface MembershipHandler {
    /**
     * Applies [event] to notification read eligibility.
     *
     * @throws PermanentMembershipException when retrying cannot resolve the event.
     */
    fun handle(event: MembershipChangedEvent): MembershipUpdateOutcome
}

/** Indicates an irreconcilable membership identity or ordering conflict. */
class MembershipStateConflictException(message: String) : RuntimeException(message)

/** Indicates a membership failure that retrying cannot resolve. */
class PermanentMembershipException(message: String, cause: Throwable) :
    RuntimeException(message, cause)

/** Transactional application service for membership eligibility events. */
@Service
@Profile("!migration")
class MembershipService(private val store: MembershipStore) : MembershipHandler {
    /**
     * Applies [event] and classifies persistence conflicts as permanent processing failures.
     *
     * @return whether the membership projection changed.
     * @throws PermanentMembershipException when the event conflicts with persisted membership
     *   state.
     */
    @Transactional
    override fun handle(event: MembershipChangedEvent): MembershipUpdateOutcome =
        try {
            val payload = event.payload
            store.apply(
                serverId = payload.serverId,
                userId = payload.userId,
                membershipId = payload.membershipId,
                present = payload.present,
                accessVersion = payload.accessVersion,
                changedAt = payload.changedAt,
            )
        } catch (conflict: MembershipStateConflictException) {
            throw PermanentMembershipException("Permanent membership state conflict", conflict)
        }
}
