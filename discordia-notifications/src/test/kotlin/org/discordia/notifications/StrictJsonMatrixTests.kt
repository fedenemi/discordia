package org.discordia.notifications

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFails
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.ChannelDeletedPayload
import org.discordia.notifications.contract.ChannelStateDeletedPayload
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MembershipChangedPayload
import org.discordia.notifications.contract.MessageCreatedPayload
import org.discordia.notifications.contract.PasswordRecoveryRequestedPayload
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope
import org.discordia.notifications.model.RecoveryEmailJobStatus
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.annotation.Import
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

@SpringBootTest(
    properties =
        [
            "DATABASE_HOST=localhost",
            "DATABASE_PORT=5432",
            "DATABASE_NAME=discordia_notifications_test",
            "DATABASE_USER=notifications_app",
            "DATABASE_PASSWORD=runtime-password",
            "RABBITMQ_HOST=localhost",
            "RABBITMQ_PORT=5672",
            "RABBITMQ_USER=notifications",
            "RABBITMQ_PASSWORD=rabbit-password",
            "SMTP_HOST=localhost",
            "SMTP_PORT=3025",
            "HEALTH_READINESS_TIMEOUT_SECONDS=2",
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
            "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
        ]
)
@Import(DisabledRabbitListenersTestConfiguration::class)
class StrictJsonMatrixTests {

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Test
    fun serializesAndDeserializesGoldenFixturesForEveryEventType() {
        val messageCreated = messageCreatedEvent()
        val membershipChanged = membershipChangedEvent()
        val channelDeleted = channelDeletedEvent()
        val passwordRecoveryRequested = passwordRecoveryRequestedEvent()
        val channelStateDeleted = channelStateDeletedEvent()

        assertGolden(
            messageCreated,
            """{"id":"00000000-0000-0000-0000-000000000010","type":"communications.message_created.v1","occurred_at":"2025-01-02T03:04:06Z","payload":{"server_id":"00000000-0000-0000-0000-000000000001","channel_id":"00000000-0000-0000-0000-000000000002","message_id":"00000000-0000-0000-0000-000000000003","author_id":"00000000-0000-0000-0000-000000000004","sequence":"7","created_at":"2025-01-02T03:04:05Z"}}""",
            object : TypeReference<EventEnvelope<MessageCreatedPayload>>() {},
        )
        assertGolden(
            membershipChanged,
            """{"id":"00000000-0000-0000-0000-000000000011","type":"servers.membership_changed.v1","occurred_at":"2025-01-02T03:04:06Z","payload":{"server_id":"00000000-0000-0000-0000-000000000001","user_id":"00000000-0000-0000-0000-000000000005","membership_id":"00000000-0000-0000-0000-000000000006","present":true,"access_version":2,"actor_id":"00000000-0000-0000-0000-000000000007","changed_at":"2025-01-02T03:04:05Z"}}""",
            object : TypeReference<EventEnvelope<MembershipChangedPayload>>() {},
        )
        assertGolden(
            channelDeleted,
            """{"id":"00000000-0000-0000-0000-000000000012","type":"servers.channel_deleted.v1","occurred_at":"2025-01-02T03:04:06Z","payload":{"server_id":"00000000-0000-0000-0000-000000000001","channel_id":"00000000-0000-0000-0000-000000000002","access_version":3,"requested_at":"2025-01-02T03:04:05Z"}}""",
            object : TypeReference<EventEnvelope<ChannelDeletedPayload>>() {},
        )
        assertGolden(
            passwordRecoveryRequested,
            """{"id":"00000000-0000-0000-0000-000000000013","type":"users.password_recovery_requested.v1","occurred_at":"2025-01-02T03:04:06Z","payload":{"user_id":"00000000-0000-0000-0000-000000000005","reset_id":"00000000-0000-0000-0000-000000000006","expires_at":"2025-01-02T03:04:05Z","protected_envelope":{"version":1,"key_id":"recovery-key-v1","nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAA"}}}""",
            object : TypeReference<EventEnvelope<PasswordRecoveryRequestedPayload>>() {},
        )
        assertGolden(
            channelStateDeleted,
            """{"id":"00000000-0000-0000-0000-000000000014","type":"notifications.channel_state_deleted.v1","occurred_at":"2025-01-02T03:04:06Z","payload":{"server_id":"00000000-0000-0000-0000-000000000001","channel_id":"00000000-0000-0000-0000-000000000002","source_event_id":"00000000-0000-0000-0000-000000000010","completed_at":"2025-01-02T03:04:05Z"}}""",
            object : TypeReference<EventEnvelope<ChannelStateDeletedPayload>>() {},
        )
    }

    @Test
    fun rejectsAllScalarArrayNullAndTokenCoercions() {
        val valid = messagePayloadJson()

        assertFails {
            objectMapper.readValue(
                valid.replace("\"sequence\":\"7\"", "\"sequence\":7"),
                MessageCreatedPayload::class.java,
            )
        }
        assertFails {
            objectMapper.readValue(
                valid.replace("\"sequence\":\"7\"", "\"sequence\":true"),
                MessageCreatedPayload::class.java,
            )
        }
        assertFails { objectMapper.readValue("\"7\"", Long::class.java) }
        assertFails { objectMapper.readValue("true", String::class.java) }
        assertFails { objectMapper.readValue("1", String::class.java) }
        assertFails { objectMapper.readValue("\"true\"", Boolean::class.java) }
        assertFails { objectMapper.readValue("1", Boolean::class.java) }
        assertFails { objectMapper.readValue("1", RecoveryEmailJobStatus::class.java) }
        assertFails { objectMapper.readValue("7.5", Long::class.java) }
        assertFails { objectMapper.readValue("\"1.5\"", Double::class.java) }
        assertFails { objectMapper.readValue("[1]", Int::class.java) }
        assertFails { objectMapper.readValue("1", object : TypeReference<List<Int>>() {}) }
        assertFails { objectMapper.readValue("null", Int::class.java) }
        assertFails {
            objectMapper.readValue(
                valid.replace(
                    "\"server_id\":\"00000000-0000-0000-0000-000000000001\"",
                    "\"server_id\":null",
                ),
                MessageCreatedPayload::class.java,
            )
        }
    }

    @Test
    fun rejectsMalformedUuidTimestampBase64DuplicatesAndTrailingTokens() {
        val valid = messagePayloadJson()

        assertFails {
            objectMapper.readValue(
                valid.replace("00000000-0000-0000-0000-000000000001", "not-a-uuid"),
                MessageCreatedPayload::class.java,
            )
        }
        assertFails {
            objectMapper.readValue(
                valid.replace(
                    "00000000-0000-0000-0000-000000000001",
                    "00000000-0000-0000-0000-00000000000A",
                ),
                MessageCreatedPayload::class.java,
            )
        }
        assertFails {
            objectMapper.readValue(
                valid.replace("2025-01-02T03:04:05Z", "not-a-timestamp"),
                MessageCreatedPayload::class.java,
            )
        }
        assertFails {
            objectMapper.readValue(
                valid.replace("\"created_at\":\"2025-01-02T03:04:05Z\"", "\"created_at\":1"),
                MessageCreatedPayload::class.java,
            )
        }
        assertFails {
            objectMapper.readValue(
                valid.replace("\"sequence\":\"7\"", "\"sequence\":\"7\",\"sequence\":\"7\""),
                MessageCreatedPayload::class.java,
            )
        }
        assertFails { objectMapper.readValue(valid + " {}", MessageCreatedPayload::class.java) }

        val protectedEnvelope =
            """{"version":1,"key_id":"recovery-key-v1","nonce":"AAAAAAAAAAAAAAAA","ciphertext":"AAAAAAAAAAAAAAAAAAAAAA"}"""
        assertEquals(
            ProtectedRecoveryEnvelope(
                version = 1,
                keyId = "recovery-key-v1",
                nonce = Base64Url.encode(ByteArray(12)),
                ciphertext = Base64Url.encode(ByteArray(16)),
            ),
            objectMapper.readValue(protectedEnvelope, ProtectedRecoveryEnvelope::class.java),
        )
        assertFails {
            objectMapper.readValue(
                protectedEnvelope.replace("AAAAAAAAAAAAAAAA", "!").replaceFirst("!", "!"),
                ProtectedRecoveryEnvelope::class.java,
            )
        }
    }

    @Test
    fun correlatesEnvelopeTypeWithItsPayload() {
        val valid = objectMapper.writeValueAsString(messageCreatedEvent())
        val mismatched = valid.replace(EventTypes.MESSAGE_CREATED, EventTypes.CHANNEL_DELETED)

        assertFails {
            objectMapper.readValue(
                mismatched,
                object : TypeReference<EventEnvelope<MessageCreatedPayload>>() {},
            )
        }
        assertFails {
            EventEnvelope(
                id = uuid("00000000-0000-0000-0000-000000000010"),
                type = EventTypes.CHANNEL_DELETED,
                occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
                payload = messageCreatedEvent().payload,
            )
        }
    }

    private fun <T> assertGolden(
        event: EventEnvelope<T>,
        expected: String,
        typeReference: TypeReference<EventEnvelope<T>>,
    ) {
        assertEquals(expected, objectMapper.writeValueAsString(event))
        assertEquals(event, objectMapper.readValue(expected, typeReference))
    }

    private fun messageCreatedEvent() =
        EventEnvelope(
            id = uuid("00000000-0000-0000-0000-000000000010"),
            type = EventTypes.MESSAGE_CREATED,
            occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
            payload =
                MessageCreatedPayload(
                    serverId = uuid("00000000-0000-0000-0000-000000000001"),
                    channelId = uuid("00000000-0000-0000-0000-000000000002"),
                    messageId = uuid("00000000-0000-0000-0000-000000000003"),
                    authorId = uuid("00000000-0000-0000-0000-000000000004"),
                    sequence = 7,
                    createdAt = Instant.parse("2025-01-02T03:04:05Z"),
                ),
        )

    private fun membershipChangedEvent() =
        EventEnvelope(
            id = uuid("00000000-0000-0000-0000-000000000011"),
            type = EventTypes.MEMBERSHIP_CHANGED,
            occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
            payload =
                MembershipChangedPayload(
                    serverId = uuid("00000000-0000-0000-0000-000000000001"),
                    userId = uuid("00000000-0000-0000-0000-000000000005"),
                    membershipId = uuid("00000000-0000-0000-0000-000000000006"),
                    present = true,
                    accessVersion = 2,
                    actorId = uuid("00000000-0000-0000-0000-000000000007"),
                    changedAt = Instant.parse("2025-01-02T03:04:05Z"),
                ),
        )

    private fun channelDeletedEvent() =
        EventEnvelope(
            id = uuid("00000000-0000-0000-0000-000000000012"),
            type = EventTypes.CHANNEL_DELETED,
            occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
            payload =
                ChannelDeletedPayload(
                    serverId = uuid("00000000-0000-0000-0000-000000000001"),
                    channelId = uuid("00000000-0000-0000-0000-000000000002"),
                    accessVersion = 3,
                    requestedAt = Instant.parse("2025-01-02T03:04:05Z"),
                ),
        )

    private fun passwordRecoveryRequestedEvent() =
        EventEnvelope(
            id = uuid("00000000-0000-0000-0000-000000000013"),
            type = EventTypes.PASSWORD_RECOVERY_REQUESTED,
            occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
            payload =
                PasswordRecoveryRequestedPayload(
                    userId = uuid("00000000-0000-0000-0000-000000000005"),
                    resetId = uuid("00000000-0000-0000-0000-000000000006"),
                    expiresAt = Instant.parse("2025-01-02T03:04:05Z"),
                    protectedEnvelope =
                        ProtectedRecoveryEnvelope(
                            version = 1,
                            keyId = "recovery-key-v1",
                            nonce = Base64Url.encode(ByteArray(12)),
                            ciphertext = Base64Url.encode(ByteArray(16)),
                        ),
                ),
        )

    private fun channelStateDeletedEvent() =
        EventEnvelope(
            id = uuid("00000000-0000-0000-0000-000000000014"),
            type = EventTypes.CHANNEL_STATE_DELETED,
            occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
            payload =
                ChannelStateDeletedPayload(
                    serverId = uuid("00000000-0000-0000-0000-000000000001"),
                    channelId = uuid("00000000-0000-0000-0000-000000000002"),
                    sourceEventId = uuid("00000000-0000-0000-0000-000000000010"),
                    completedAt = Instant.parse("2025-01-02T03:04:05Z"),
                ),
        )

    private fun messagePayloadJson(): String =
        """{"server_id":"00000000-0000-0000-0000-000000000001","channel_id":"00000000-0000-0000-0000-000000000002","message_id":"00000000-0000-0000-0000-000000000003","author_id":"00000000-0000-0000-0000-000000000004","sequence":"7","created_at":"2025-01-02T03:04:05Z"}"""

    private fun uuid(value: String): UUID = UUID.fromString(value)
}
