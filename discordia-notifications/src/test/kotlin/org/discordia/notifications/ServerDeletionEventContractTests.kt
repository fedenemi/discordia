package org.discordia.notifications

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFails
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.ServerDeletedPayload
import org.discordia.notifications.contract.ServerStateDeletedPayload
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
class ServerDeletionEventContractTests {
    @Autowired private lateinit var mapper: ObjectMapper

    @Test
    fun acceptsAndSerializesTheCanonicalRequestFixture() {
        val event = mapper.readValue(REQUEST, REQUEST_TYPE)

        assertEquals(REQUEST_ID, event.id)
        assertEquals(EventTypes.SERVER_DELETED, event.type)
        assertEquals(
            ServerDeletedPayload(
                serverId = SERVER_ID,
                accessVersion = 9,
                requestedByUserId = STAFF_ID,
                requestedAt = Instant.parse("2025-01-02T03:04:05Z"),
            ),
            event.payload,
        )
        assertEquals(REQUEST, mapper.writeValueAsString(event))
    }

    @Test
    fun acceptsAndSerializesTheCanonicalAcknowledgementFixture() {
        val event = mapper.readValue(ACKNOWLEDGEMENT, ACKNOWLEDGEMENT_TYPE)

        assertEquals(EventTypes.SERVER_STATE_DELETED, event.type)
        assertEquals(SERVER_ID, event.payload.serverId)
        assertEquals(REQUEST_ID, event.payload.sourceEventId)
        assertEquals(Instant.parse("2025-01-02T03:04:07Z"), event.payload.completedAt)
        assertEquals(ACKNOWLEDGEMENT, mapper.writeValueAsString(event))
    }

    @Test
    fun requestAndAcknowledgementAcceptAdditiveFields() {
        val extendedRequest =
            REQUEST.replace("\"payload\":{", "\"future_envelope_field\":true,\"payload\":{")
                .replace("\"access_version\":9", "\"access_version\":9,\"future\":42")
        val extendedAck =
            ACKNOWLEDGEMENT.replace("\"payload\":{", "\"future_envelope_field\":true,\"payload\":{")
                .replace("\"source_event_id\":", "\"future\":42,\"source_event_id\":")

        assertEquals(
            mapper.readValue(REQUEST, REQUEST_TYPE),
            mapper.readValue(extendedRequest, REQUEST_TYPE),
        )
        assertEquals(
            mapper.readValue(ACKNOWLEDGEMENT, ACKNOWLEDGEMENT_TYPE),
            mapper.readValue(extendedAck, ACKNOWLEDGEMENT_TYPE),
        )
    }

    @Test
    fun rejectsInvalidVersionsIdentifiersTimestampsAndDuplicateKeys() {
        listOf("0", "-1", "1.0", "\"9\"", "null").forEach { value ->
            assertFails {
                mapper.readValue(
                    REQUEST.replace("\"access_version\":9", "\"access_version\":$value"),
                    REQUEST_TYPE,
                )
            }
        }
        listOf(
                REQUEST.replace("servers.server_deleted.v1", "servers.server_deleted.v2"),
                REQUEST.replace(STAFF_ID.toString(), "not-a-uuid"),
                REQUEST.replace("2025-01-02T03:04:05Z", "2025-01-02T00:04:05-03:00"),
                REQUEST.replace(
                    "\"id\":\"$REQUEST_ID\"",
                    "\"id\":\"$REQUEST_ID\",\"id\":\"$REQUEST_ID\"",
                ),
                REQUEST + " {}",
            )
            .forEach { json -> assertFails { mapper.readValue(json, REQUEST_TYPE) } }
        assertFails {
            mapper.readValue(
                ACKNOWLEDGEMENT.replace(
                    "notifications.server_state_deleted.v1",
                    "notifications.server_state_deleted.v2",
                ),
                ACKNOWLEDGEMENT_TYPE,
            )
        }
    }

    companion object {
        private val REQUEST_ID = UUID.fromString("00000000-0000-0000-0000-000000000227")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val STAFF_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val REQUEST_TYPE = object : TypeReference<EventEnvelope<ServerDeletedPayload>>() {}
        private val ACKNOWLEDGEMENT_TYPE =
            object : TypeReference<EventEnvelope<ServerStateDeletedPayload>>() {}
        private val REQUEST =
            checkNotNull(
                    ServerDeletionEventContractTests::class
                        .java
                        .getResource("/contracts/dis-227/server-deleted.json")
                )
                .readText()
                .trimEnd()
        private val ACKNOWLEDGEMENT =
            checkNotNull(
                    ServerDeletionEventContractTests::class
                        .java
                        .getResource("/contracts/dis-227/server-state-deleted.json")
                )
                .readText()
                .trimEnd()
    }
}
