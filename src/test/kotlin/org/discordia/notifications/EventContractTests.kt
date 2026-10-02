package org.discordia.notifications

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFails
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MessageCreatedPayload
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.annotation.Import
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
class EventContractTests {

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Test
    fun serializesTheGoldenMessageCreatedEnvelope() {
        val payload =
            MessageCreatedPayload(
                serverId = UUID.fromString("00000000-0000-0000-0000-000000000001"),
                channelId = UUID.fromString("00000000-0000-0000-0000-000000000002"),
                messageId = UUID.fromString("00000000-0000-0000-0000-000000000003"),
                authorId = UUID.fromString("00000000-0000-0000-0000-000000000004"),
                sequence = 7,
                createdAt = Instant.parse("2025-01-02T03:04:05Z"),
            )
        val event =
            EventEnvelope(
                id = UUID.fromString("00000000-0000-0000-0000-000000000005"),
                type = EventTypes.MESSAGE_CREATED,
                occurredAt = Instant.parse("2025-01-02T03:04:06Z"),
                payload = payload,
            )

        assertEquals(
            """{"id":"00000000-0000-0000-0000-000000000005","type":"communications.message_created.v1","occurred_at":"2025-01-02T03:04:06Z","payload":{"server_id":"00000000-0000-0000-0000-000000000001","channel_id":"00000000-0000-0000-0000-000000000002","message_id":"00000000-0000-0000-0000-000000000003","author_id":"00000000-0000-0000-0000-000000000004","sequence":"7","created_at":"2025-01-02T03:04:05Z"}}""",
            objectMapper.writeValueAsString(event),
        )
    }

    @Test
    fun rejectsScalarCoercionButIgnoresForwardCompatibleFields() {
        val valid =
            """
            {
              "server_id": "00000000-0000-0000-0000-000000000001",
              "channel_id": "00000000-0000-0000-0000-000000000002",
              "message_id": "00000000-0000-0000-0000-000000000003",
              "author_id": "00000000-0000-0000-0000-000000000004",
              "sequence": "7",
              "created_at": "2025-01-02T03:04:05Z",
              "future_field": "ignored"
            }
            """
                .trimIndent()
        assertEquals(7, objectMapper.readValue(valid, MessageCreatedPayload::class.java).sequence)

        val coerced = valid.replace("\"sequence\": \"7\"", "\"sequence\": 7")
        assertFails { objectMapper.readValue(coerced, MessageCreatedPayload::class.java) }
    }

    @Test
    fun rejectsNonUtcInstantsAndNonCanonicalUuids() {
        val invalidInstant =
            """
            {"server_id":"00000000-0000-0000-0000-000000000001","channel_id":"00000000-0000-0000-0000-000000000002","message_id":"00000000-0000-0000-0000-000000000003","author_id":"00000000-0000-0000-0000-000000000004","sequence":"7","created_at":"2025-01-02T00:00:00+00:00"}
            """
        assertFails { objectMapper.readValue(invalidInstant, MessageCreatedPayload::class.java) }

        val invalidUuid =
            invalidInstant.replace(
                "00000000-0000-0000-0000-000000000001",
                "00000000000000000000000000000001",
            )
        assertFails { objectMapper.readValue(invalidUuid, MessageCreatedPayload::class.java) }
    }
}
