package org.discordia.notifications

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFails
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.ChannelDeletedPayload
import org.discordia.notifications.contract.ChannelStateDeletedPayload
import org.discordia.notifications.contract.MembershipChangedPayload
import org.discordia.notifications.contract.PasswordRecoveryRequestedPayload
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope
import org.discordia.notifications.model.ChannelActivity
import org.discordia.notifications.model.ChannelDeletionAck
import org.discordia.notifications.model.ChannelDeletionAckStatus
import org.discordia.notifications.model.ChannelRead
import org.discordia.notifications.model.ChannelReadId
import org.discordia.notifications.model.EmailDeliveryAttempt
import org.discordia.notifications.model.EmailDeliveryAttemptStatus
import org.discordia.notifications.model.MembershipReadScope
import org.discordia.notifications.model.RecoveryEmailJob
import org.discordia.notifications.model.RecoveryEmailJobStatus
import org.junit.jupiter.api.Test

class PlatformModelTests {

    private val serverId = UUID.fromString("00000000-0000-0000-0000-000000000001")
    private val channelId = UUID.fromString("00000000-0000-0000-0000-000000000002")
    private val membershipId = UUID.fromString("00000000-0000-0000-0000-000000000003")
    private val userId = UUID.fromString("00000000-0000-0000-0000-000000000004")
    private val eventId = UUID.fromString("00000000-0000-0000-0000-000000000005")
    private val now = Instant.parse("2025-01-02T03:04:05Z")

    @Test
    fun constructsAndMapsAllPersistenceModels() {
        val activity =
            ChannelActivity(
                channelId = channelId,
                serverId = serverId,
                latestMessageSequence = 8,
                latestMessageAt = now,
                deleted = true,
                deletedAt = now,
                deletionEventId = eventId,
            )
        assertEquals(channelId, activity.channelId)
        assertEquals(true, activity.deleted)

        val scope =
            MembershipReadScope(
                membershipId = membershipId,
                serverId = serverId,
                userId = userId,
                accessVersion = 2,
                active = false,
                changedAt = now,
                removedAt = now,
            )
        assertEquals(2, scope.accessVersion)
        assertEquals(false, scope.active)

        val readId = ChannelReadId(membershipId, channelId)
        val read = ChannelRead(readId, serverId, 8, now)
        assertEquals(readId, read.id)
        assertEquals(8, read.readSequence)

        val job =
            RecoveryEmailJob(
                sourceEventId = eventId,
                resetId = UUID.fromString("00000000-0000-0000-0000-000000000006"),
                userId = userId,
                envelopeFingerprint = ByteArray(32) { 1 },
                protectedPayload = byteArrayOf(2, 3),
                encryptionKeyId = "key-1",
                expiresAt = now,
                status = RecoveryEmailJobStatus.sending,
                attemptCount = 1,
                nextAttemptAt = now,
                leaseId = UUID.fromString("00000000-0000-0000-0000-000000000007"),
                leaseExpiresAt = now,
                createdAt = now,
                updatedAt = now,
            )
        assertEquals(eventId, job.sourceEventId)
        assertEquals(RecoveryEmailJobStatus.sending, job.status)

        val attempt =
            EmailDeliveryAttempt(
                attemptId = UUID.fromString("00000000-0000-0000-0000-000000000008"),
                job = job,
                attemptNumber = 2,
                status = EmailDeliveryAttemptStatus.sent,
                startedAt = now,
                completedAt = now,
                outcomeCode = "250",
            )
        assertEquals(job, attempt.job)
        assertEquals(EmailDeliveryAttemptStatus.sent, attempt.status)

        val ack =
            ChannelDeletionAck(
                eventId = eventId,
                channelId = channelId,
                serverId = serverId,
                publicationStatus = ChannelDeletionAckStatus.published,
                receivedAt = now,
                publishedAt = now,
                updatedAt = now,
            )
        assertEquals(channelId, ack.channelId)
        assertEquals(ChannelDeletionAckStatus.published, ack.publicationStatus)
    }

    @Test
    fun exposesStableEnumAliases() {
        assertEquals(RecoveryEmailJobStatus.pending, RecoveryEmailJobStatus.PENDING)
        assertEquals(RecoveryEmailJobStatus.sending, RecoveryEmailJobStatus.SENDING)
        assertEquals(RecoveryEmailJobStatus.sent, RecoveryEmailJobStatus.SENT)
        assertEquals(RecoveryEmailJobStatus.expired, RecoveryEmailJobStatus.EXPIRED)
        assertEquals(RecoveryEmailJobStatus.failed, RecoveryEmailJobStatus.FAILED)
        assertEquals(EmailDeliveryAttemptStatus.started, EmailDeliveryAttemptStatus.STARTED)
        assertEquals(EmailDeliveryAttemptStatus.sent, EmailDeliveryAttemptStatus.SENT)
        assertEquals(
            EmailDeliveryAttemptStatus.transient_failure,
            EmailDeliveryAttemptStatus.TRANSIENT_FAILURE,
        )
        assertEquals(
            EmailDeliveryAttemptStatus.permanent_failure,
            EmailDeliveryAttemptStatus.PERMANENT_FAILURE,
        )
        assertEquals(EmailDeliveryAttemptStatus.unknown, EmailDeliveryAttemptStatus.UNKNOWN)
        assertEquals(ChannelDeletionAckStatus.pending, ChannelDeletionAckStatus.PENDING)
        assertEquals(ChannelDeletionAckStatus.published, ChannelDeletionAckStatus.PUBLISHED)
        assertEquals(ChannelDeletionAckStatus.failed, ChannelDeletionAckStatus.FAILED)
    }

    @Test
    fun validatesProtectedRecoveryEnvelopesAndConstructsAllPayloads() {
        val nonce = Base64Url.encode(ByteArray(12))
        val ciphertext = Base64Url.encode(ByteArray(16))
        val envelope = ProtectedRecoveryEnvelope(1, "key-1", nonce, ciphertext)

        assertEquals(12, Base64Url.decode(nonce).size)
        assertEquals(16, Base64Url.decode(ciphertext).size)
        assertEquals(
            serverId,
            MembershipChangedPayload(serverId, userId, membershipId, true, 2, userId, now).serverId,
        )
        assertEquals(channelId, ChannelDeletedPayload(serverId, channelId, 2, now).channelId)
        assertEquals(
            envelope,
            PasswordRecoveryRequestedPayload(userId, eventId, now, envelope).protectedEnvelope,
        )
        assertEquals(
            eventId,
            ChannelStateDeletedPayload(serverId, channelId, eventId, now).sourceEventId,
        )

        assertFails { Base64Url.decode("AA=") }
        assertFails { Base64Url.decode("A") }
        assertFails { ProtectedRecoveryEnvelope(0, "key-1", nonce, ciphertext) }
        assertFails { ProtectedRecoveryEnvelope(1, "", nonce, ciphertext) }
        assertFails { ProtectedRecoveryEnvelope(1, "k".repeat(129), nonce, ciphertext) }
        assertFails {
            ProtectedRecoveryEnvelope(1, "key-1", Base64Url.encode(ByteArray(11)), ciphertext)
        }
        assertFails {
            ProtectedRecoveryEnvelope(1, "key-1", nonce, Base64Url.encode(ByteArray(15)))
        }
        assertFails {
            ProtectedRecoveryEnvelope(1, "key-1", nonce, Base64Url.encode(ByteArray(1025)))
        }
    }
}
