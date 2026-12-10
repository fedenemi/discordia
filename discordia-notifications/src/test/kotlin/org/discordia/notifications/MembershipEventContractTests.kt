package org.discordia.notifications

import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFails
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MembershipChangedEvent
import org.discordia.notifications.contract.MembershipChangedPayload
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
class MembershipEventContractTests {

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Test
    fun acceptsDocumentedFixtureAndAdditiveFields() {
        val json =
            VALID_EVENT.replace(
                    "\"changed_at\":\"2025-01-02T03:04:05Z\"",
                    "\"changed_at\":\"2025-01-02T03:04:05Z\",\"future_payload_field\":42",
                )
                .replace("\"payload\":{", "\"future_envelope_field\":true,\"payload\":{")

        val event = objectMapper.readValue(json, MEMBERSHIP_EVENT_TYPE)

        assertEquals(EVENT_ID, event.id)
        assertEquals(EventTypes.MEMBERSHIP_CHANGED, event.type)
        assertEquals(OCCURRED_AT, event.occurredAt)
        assertEquals(
            MembershipChangedPayload(
                serverId = SERVER_ID,
                userId = USER_ID,
                membershipId = MEMBERSHIP_ID,
                present = true,
                accessVersion = 2,
                actorId = ACTOR_ID,
                changedAt = CHANGED_AT,
            ),
            event.payload,
        )
    }

    @Test
    fun serializesTheDocumentedFixture() {
        val event =
            EventEnvelope(
                id = EVENT_ID,
                type = EventTypes.MEMBERSHIP_CHANGED,
                occurredAt = OCCURRED_AT,
                payload =
                    MembershipChangedPayload(
                        serverId = SERVER_ID,
                        userId = USER_ID,
                        membershipId = MEMBERSHIP_ID,
                        present = true,
                        accessVersion = 2,
                        actorId = ACTOR_ID,
                        changedAt = CHANGED_AT,
                    ),
            )

        assertEquals(VALID_EVENT, objectMapper.writeValueAsString(event))
    }

    @Test
    fun requiresPositiveJsonIntegerAccessVersion() {
        assertEquals(1, parse(replaceVersion("1")).payload.accessVersion)

        listOf("0", "-1", "1.0", "\"1\"", "true", "null").forEach { value ->
            assertFails("access_version=$value must be rejected") { parse(replaceVersion(value)) }
        }
    }

    @Test
    fun requiresBooleanPresenceWithoutScalarCoercion() {
        listOf("\"true\"", "1", "0", "null", "[]", "{}").forEach { value ->
            assertFails("present=$value must be rejected") {
                parse(VALID_EVENT.replace("\"present\":true", "\"present\":$value"))
            }
        }
    }

    @Test
    fun rejectsWrongEventType() {
        assertFails {
            parse(VALID_EVENT.replace(EventTypes.MEMBERSHIP_CHANGED, EventTypes.MESSAGE_CREATED))
        }
    }

    @Test
    fun rejectsMalformedOrNonCanonicalUuids() {
        listOf(
                "not-a-uuid",
                "00000000000000000000000000000001",
                "00000000-0000-0000-0000-00000000000A",
            )
            .forEach { value ->
                assertFails("UUID $value must be rejected") {
                    parse(VALID_EVENT.replace(SERVER_ID.toString(), value))
                }
            }
    }

    @Test
    fun rejectsMalformedOrNonUtcTimestamps() {
        listOf(
                "not-a-time",
                "2025-01-02T00:04:05-03:00",
                "2025-01-02T03:04:05+00:00",
                "2025-01-02T03:04:05",
            )
            .forEach { value ->
                assertFails("timestamp $value must be rejected") {
                    parse(VALID_EVENT.replace(CHANGED_AT.toString(), value))
                }
            }
    }

    @Test
    fun rejectsDuplicateEnvelopeAndPayloadKeys() {
        val duplicateEnvelope =
            VALID_EVENT.replace("\"id\":\"$EVENT_ID\"", "\"id\":\"$EVENT_ID\",\"id\":\"$EVENT_ID\"")
        val duplicatePayload =
            VALID_EVENT.replace("\"access_version\":2", "\"access_version\":2,\"access_version\":3")

        assertFails { parse(duplicateEnvelope) }
        assertFails { parse(duplicatePayload) }
    }

    @Test
    fun rejectsMissingNullAndWrongShapeFields() {
        val invalid =
            listOf(
                VALID_EVENT.replace("\"actor_id\":\"$ACTOR_ID\",", ""),
                VALID_EVENT.replace(
                    "\"membership_id\":\"$MEMBERSHIP_ID\"",
                    "\"membership_id\":null",
                ),
                VALID_EVENT.replace(Regex("\"payload\":\\{.*}}$"), "\"payload\":[]}"),
                VALID_EVENT + " {}",
            )

        invalid.forEach { json -> assertFails { parse(json) } }
    }

    private fun parse(json: String): MembershipChangedEvent =
        objectMapper.readValue(json, MEMBERSHIP_EVENT_TYPE)

    private fun replaceVersion(value: String): String =
        VALID_EVENT.replace("\"access_version\":2", "\"access_version\":$value")

    companion object {
        private val EVENT_ID = UUID.fromString("00000000-0000-0000-0000-000000000008")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val ACTOR_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val CHANGED_AT = Instant.parse("2025-01-02T03:04:05Z")
        private val OCCURRED_AT = Instant.parse("2025-01-02T03:04:06Z")
        private val MEMBERSHIP_EVENT_TYPE = object : TypeReference<MembershipChangedEvent>() {}
        private val VALID_EVENT =
            """{"id":"$EVENT_ID","type":"servers.membership_changed.v1","occurred_at":"$OCCURRED_AT","payload":{"server_id":"$SERVER_ID","user_id":"$USER_ID","membership_id":"$MEMBERSHIP_ID","present":true,"access_version":2,"actor_id":"$ACTOR_ID","changed_at":"$CHANGED_AT"}}"""
    }
}
