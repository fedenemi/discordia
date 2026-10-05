package org.discordia.notifications.contract

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.annotation.Import
import tools.jackson.databind.DatabindException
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
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
            "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
        ]
)
@Import(DisabledRabbitListenersTestConfiguration::class)
class DecimalStringSequenceTests {

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Test
    fun roundTripsPositiveLongAsDecimalString() {
        val payload = payload(sequence = 7)

        val json = objectMapper.writeValueAsString(payload)

        assertEquals("7", objectMapper.readTree(json).path("sequence").stringValue())
        assertEquals(payload, objectMapper.readValue(json, MessageCreatedPayload::class.java))
    }

    @Test
    fun acceptsLargestSignedLongValue() {
        val json = payloadJson(Long.MAX_VALUE.toString())

        assertEquals(
            Long.MAX_VALUE,
            objectMapper.readValue(json, MessageCreatedPayload::class.java).sequence,
        )
    }

    @Test
    fun rejectsNonPositiveSignedWhitespaceExponentAndOverflowStrings() {
        listOf("0", "-1", "+1", " 7", "7 ", "1e3", "9223372036854775808").forEach { sequence ->
            assertFailsWith<DatabindException>("Expected sequence '$sequence' to be rejected") {
                objectMapper.readValue(payloadJson(sequence), MessageCreatedPayload::class.java)
            }
        }
    }

    @Test
    fun rejectsNumericNullAndArrayJsonValues() {
        listOf("7", "null", "[\"7\"]").forEach { sequenceJson ->
            assertFailsWith<DatabindException>(
                "Expected sequence JSON $sequenceJson to be rejected"
            ) {
                objectMapper.readValue(
                    payloadJsonValue(sequenceJson),
                    MessageCreatedPayload::class.java,
                )
            }
        }
    }

    private fun payload(sequence: Long) =
        MessageCreatedPayload(
            serverId = UUID.fromString("00000000-0000-0000-0000-000000000001"),
            channelId = UUID.fromString("00000000-0000-0000-0000-000000000002"),
            messageId = UUID.fromString("00000000-0000-0000-0000-000000000003"),
            authorId = UUID.fromString("00000000-0000-0000-0000-000000000004"),
            sequence = sequence,
            createdAt = Instant.parse("2025-01-02T03:04:05Z"),
        )

    private fun payloadJson(sequence: String): String = payloadJsonValue("\"$sequence\"")

    private fun payloadJsonValue(sequenceJson: String): String =
        """
        {
          "server_id":"00000000-0000-0000-0000-000000000001",
          "channel_id":"00000000-0000-0000-0000-000000000002",
          "message_id":"00000000-0000-0000-0000-000000000003",
          "author_id":"00000000-0000-0000-0000-000000000004",
          "sequence":$sequenceJson,
          "created_at":"2025-01-02T03:04:05Z"
        }
        """
            .trimIndent()
}
