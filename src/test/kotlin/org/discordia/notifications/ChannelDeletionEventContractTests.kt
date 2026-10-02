package org.discordia.notifications

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFails
import org.discordia.notifications.contract.ChannelDeletedEvent
import org.discordia.notifications.contract.ChannelDeletedPayload
import org.discordia.notifications.contract.ChannelStateDeletedEvent
import org.discordia.notifications.contract.ChannelStateDeletedPayload
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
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
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
            "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
        ]
)
@Import(DisabledRabbitListenersTestConfiguration::class)
class ChannelDeletionEventContractTests {

    @Autowired private lateinit var mapper: ObjectMapper

    @Test
    fun acceptsAndSerializesTheDis165DeletionRequestFixture() {
        val event = parseRequest(REQUEST)

        assertEquals(REQUEST_ID, event.id)
        assertEquals(EventTypes.CHANNEL_DELETED, event.type)
        assertEquals(Instant.parse("2025-01-02T03:04:06Z"), event.occurredAt)
        assertEquals(
            ChannelDeletedPayload(
                serverId = SERVER_ID,
                channelId = CHANNEL_ID,
                accessVersion = 3,
                requestedAt = Instant.parse("2025-01-02T03:04:05Z"),
            ),
            event.payload,
        )
        assertEquals(REQUEST, mapper.writeValueAsString(event))
    }

    @Test
    fun acceptsAndSerializesTheDis165AcknowledgementFixture() {
        val event = parseAcknowledgement(ACKNOWLEDGEMENT)

        assertEquals(UUID.fromString("00000000-0000-0000-0000-000000000014"), event.id)
        assertEquals(EventTypes.CHANNEL_STATE_DELETED, event.type)
        assertEquals(REQUEST_ID, event.payload.sourceEventId)
        assertEquals(SERVER_ID, event.payload.serverId)
        assertEquals(CHANNEL_ID, event.payload.channelId)
        assertEquals(Instant.parse("2025-01-02T03:04:05Z"), event.payload.completedAt)
        assertEquals(ACKNOWLEDGEMENT, mapper.writeValueAsString(event))
    }

    @Test
    fun additiveEnvelopeAndPayloadFieldsRemainCompatible() {
        val extendedRequest =
            REQUEST.replace("\"payload\":{", "\"future_envelope_field\":true,\"payload\":{")
                .replace("\"access_version\":3", "\"access_version\":3,\"future_payload_field\":42")
        val extendedAcknowledgement =
            ACKNOWLEDGEMENT.replace("\"payload\":{", "\"future_envelope_field\":true,\"payload\":{")
                .replace(
                    "\"source_event_id\":\"$REQUEST_ID\"",
                    "\"source_event_id\":\"$REQUEST_ID\",\"future_payload_field\":42",
                )

        assertEquals(parseRequest(REQUEST), parseRequest(extendedRequest))
        assertEquals(
            parseAcknowledgement(ACKNOWLEDGEMENT),
            parseAcknowledgement(extendedAcknowledgement),
        )
    }

    @Test
    fun requestRequiresKnownVersionAndPositiveIntegerAccessVersion() {
        listOf("0", "-1", "1.0", "\"1\"", "true", "null", "[]").forEach { value ->
            assertFails("access_version=$value must be rejected") {
                parseRequest(REQUEST.replace("\"access_version\":3", "\"access_version\":$value"))
            }
        }
        assertFails {
            parseRequest(
                REQUEST.replace("servers.channel_deleted.v1", "servers.channel_deleted.v2")
            )
        }
        assertFails {
            parseAcknowledgement(
                ACKNOWLEDGEMENT.replace(
                    "notifications.channel_state_deleted.v1",
                    "notifications.channel_state_deleted.v2",
                )
            )
        }
    }

    @Test
    fun rejectsMalformedIdentifiersTimestampsAndEnvelopeShapes() {
        val invalid =
            listOf(
                REQUEST.replace(SERVER_ID.toString(), "not-a-uuid"),
                REQUEST.replace(CHANNEL_ID.toString(), "00000000000000000000000000000002"),
                REQUEST.replace(CHANNEL_ID.toString(), "00000000-0000-0000-0000-00000000000A"),
                REQUEST.replace("2025-01-02T03:04:05Z", "2025-01-02T03:04:05+00:00"),
                REQUEST.replace("2025-01-02T03:04:06Z", "2025-01-02T00:04:06-03:00"),
                REQUEST.replace("\"requested_at\":\"2025-01-02T03:04:05Z\"", "\"requested_at\":1"),
                REQUEST.replace("\"payload\":{", "\"payload\":[{"),
                REQUEST.replace("\"id\":\"$REQUEST_ID\"", "\"id\":null"),
                REQUEST.replace("\"requested_at\":\"2025-01-02T03:04:05Z\"", ""),
                REQUEST + " {}",
            )
        invalid.forEach { json -> assertFails { parseRequest(json) } }
    }

    @Test
    fun rejectsDuplicateKeysAndMalformedAcknowledgements() {
        val invalidRequests =
            listOf(
                REQUEST.replace(
                    "\"id\":\"$REQUEST_ID\"",
                    "\"id\":\"$REQUEST_ID\",\"id\":\"$REQUEST_ID\"",
                ),
                REQUEST.replace("\"access_version\":3", "\"access_version\":3,\"access_version\":4"),
            )
        invalidRequests.forEach { json -> assertFails { parseRequest(json) } }

        val invalidAcknowledgements =
            listOf(
                ACKNOWLEDGEMENT.replace(REQUEST_ID.toString(), "not-a-uuid"),
                ACKNOWLEDGEMENT.replace("2025-01-02T03:04:05Z", "2025-01-02T03:04:05+00:00"),
                ACKNOWLEDGEMENT.replace(
                    "\"source_event_id\":\"$REQUEST_ID\"",
                    "\"source_event_id\":null",
                ),
                ACKNOWLEDGEMENT.replace(
                    "\"completed_at\":\"2025-01-02T03:04:05Z\"",
                    "\"completed_at\":3",
                ),
                ACKNOWLEDGEMENT.replace(
                    "\"source_event_id\":\"$REQUEST_ID\"",
                    "\"source_event_id\":\"$REQUEST_ID\",\"source_event_id\":\"$REQUEST_ID\"",
                ),
            )
        invalidAcknowledgements.forEach { json -> assertFails { parseAcknowledgement(json) } }
    }

    private fun parseRequest(json: String): ChannelDeletedEvent =
        mapper.readValue(json, REQUEST_TYPE)

    private fun parseAcknowledgement(json: String): ChannelStateDeletedEvent =
        mapper.readValue(json, ACKNOWLEDGEMENT_TYPE)

    companion object {
        private val REQUEST_ID = UUID.fromString("00000000-0000-0000-0000-000000000012")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val REQUEST_TYPE = object : TypeReference<EventEnvelope<ChannelDeletedPayload>>() {}
        private val ACKNOWLEDGEMENT_TYPE =
            object : TypeReference<EventEnvelope<ChannelStateDeletedPayload>>() {}
        private val REQUEST =
            checkNotNull(
                    ChannelDeletionEventContractTests::class
                        .java
                        .getResource("/contracts/dis-165/channel-deleted.json")
                )
                .readText()
                .trimEnd()
        private val ACKNOWLEDGEMENT =
            checkNotNull(
                    ChannelDeletionEventContractTests::class
                        .java
                        .getResource("/contracts/dis-165/channel-state-deleted.json")
                )
                .readText()
                .trimEnd()
    }
}
