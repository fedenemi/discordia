package org.discordia.notifications.messaging

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import org.discordia.notifications.application.MembershipHandler
import org.discordia.notifications.application.MembershipUpdateOutcome
import org.discordia.notifications.application.PermanentMembershipException
import org.discordia.notifications.contract.MembershipChangedEvent
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.Test
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.annotation.Import
import org.springframework.dao.TransientDataAccessResourceException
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
class MembershipConsumerTests {

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Test
    fun parsesAndDispatchesValidEnvelopeExactlyOncePerInvocation() {
        val events = mutableListOf<MembershipChangedEvent>()
        val consumer =
            MembershipConsumer(
                objectMapper,
                MembershipHandler { event ->
                    events += event
                    MembershipUpdateOutcome.APPLIED
                },
            )

        val outcome = consumer.consume(VALID_EVENT.toByteArray())

        assertEquals(MembershipUpdateOutcome.APPLIED, outcome)
        assertEquals(1, events.size)
        assertEquals(7, events.single().payload.accessVersion)
    }

    @Test
    fun returnsUnchangedHandlerOutcome() {
        val consumer =
            MembershipConsumer(
                objectMapper,
                MembershipHandler { MembershipUpdateOutcome.UNCHANGED },
            )

        assertEquals(MembershipUpdateOutcome.UNCHANGED, consumer.consume(VALID_EVENT.toByteArray()))
    }

    @Test
    fun rejectsWrongEventTypeWithoutDispatch() {
        assertRejectedWithoutDispatch(
            VALID_EVENT.replace("servers.membership_changed.v1", "servers.channel_deleted.v1")
        )
    }

    @Test
    fun rejectsMalformedBodiesWithoutDispatch() {
        listOf(
                "not-json",
                "null",
                VALID_EVENT + " {}",
                VALID_EVENT.replace("\"access_version\":7", "\"access_version\":0"),
                VALID_EVENT.replace("\"access_version\":7", "\"access_version\":7.0"),
                VALID_EVENT.replace("\"access_version\":7", "\"access_version\":\"7\""),
                VALID_EVENT.replace("\"present\":true", "\"present\":\"true\""),
                VALID_EVENT.replace("00000000-0000-0000-0000-000000000001", "not-a-uuid"),
                VALID_EVENT.replace("2025-01-02T03:04:05Z", "2025-01-02T00:04:05-03:00"),
                VALID_EVENT.replace(
                    "\"access_version\":7",
                    "\"access_version\":7,\"access_version\":8",
                ),
            )
            .forEach(::assertRejectedWithoutDispatch)
    }

    @Test
    fun convertsPermanentApplicationFailureToNonRequeueRejection() {
        val permanent =
            PermanentMembershipException("membership conflict", IllegalStateException("conflict"))
        val consumer = MembershipConsumer(objectMapper, MembershipHandler { throw permanent })

        val thrown =
            assertFailsWith<AmqpRejectAndDontRequeueException> {
                consumer.consume(VALID_EVENT.toByteArray())
            }

        assertSame(permanent, thrown.cause)
    }

    @Test
    fun letsTransientFailureReachRetryInterceptor() {
        val transient = TransientDataAccessResourceException("database unavailable")
        val consumer = MembershipConsumer(objectMapper, MembershipHandler { throw transient })

        val thrown =
            assertFailsWith<TransientDataAccessResourceException> {
                consumer.consume(VALID_EVENT.toByteArray())
            }

        assertSame(transient, thrown)
    }

    private fun assertRejectedWithoutDispatch(body: String) {
        var calls = 0
        val consumer =
            MembershipConsumer(
                objectMapper,
                MembershipHandler {
                    calls += 1
                    MembershipUpdateOutcome.APPLIED
                },
            )

        assertFailsWith<AmqpRejectAndDontRequeueException> { consumer.consume(body.toByteArray()) }
        assertEquals(0, calls)
    }

    companion object {
        private val VALID_EVENT =
            """
            {
              "id":"00000000-0000-0000-0000-000000000008",
              "type":"servers.membership_changed.v1",
              "occurred_at":"2025-01-02T03:04:06Z",
              "payload":{
                "server_id":"00000000-0000-0000-0000-000000000001",
                "user_id":"00000000-0000-0000-0000-000000000002",
                "membership_id":"00000000-0000-0000-0000-000000000003",
                "present":true,
                "access_version":7,
                "actor_id":"00000000-0000-0000-0000-000000000004",
                "changed_at":"2025-01-02T03:04:05Z"
              }
            }
            """
                .trimIndent()
    }
}
