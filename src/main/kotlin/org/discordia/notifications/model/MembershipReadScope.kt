package org.discordia.notifications.model

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.Id
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

/**
 * Materialized membership scope used to determine which channel reads remain valid.
 *
 * @property membershipId membership represented by this scope.
 * @property serverId server to which the membership belongs.
 * @property userId user represented by the membership.
 * @property accessVersion latest server access-state version applied to this scope.
 * @property active whether the membership currently grants access.
 * @property changedAt instant of the latest membership-state change.
 * @property removedAt instant at which access was removed, when inactive.
 */
@Entity
@Table(name = "membership_read_scopes")
class MembershipReadScope(
    @field:Id
    @field:Column(name = "membership_id", nullable = false, columnDefinition = "uuid")
    var membershipId: UUID = ZERO_UUID,
    @field:Column(name = "server_id", nullable = false, columnDefinition = "uuid")
    var serverId: UUID = ZERO_UUID,
    @field:Column(name = "user_id", nullable = false, columnDefinition = "uuid")
    var userId: UUID = ZERO_UUID,
    @field:Column(name = "access_version", nullable = false) var accessVersion: Long = 1,
    @field:Column(name = "is_active", nullable = false) var active: Boolean = true,
    @field:Column(name = "changed_at", nullable = false) var changedAt: Instant = Instant.EPOCH,
    @field:Column(name = "removed_at") var removedAt: Instant? = null,
) {
    companion object {
        /** Placeholder required by JPA's no-argument construction path. */
        private val ZERO_UUID: UUID = UUID(0, 0)
    }
}
