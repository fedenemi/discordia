package org.discordia.notifications.messaging

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import org.discordia.notifications.application.ChannelActivityHandler
import org.discordia.notifications.application.ChannelActivityUpdateOutcome
import org.discordia.notifications.application.PermanentChannelActivityException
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
class ChannelActivityConsumerTests {

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Test
    fun parsesAndDispatchesValidEnvelopeExactlyOncePerInvocation() {
        val events = mutableListOf<Any>()
        val consumer =
            ChannelActivityConsumer(
                objectMapper,
                ChannelActivityHandler { event ->
                    events += event
                    ChannelActivityUpdateOutcome.ADVANCED
                },
            )

        val outcome = consumer.consume(VALID_EVENT.toByteArray())

        assertEquals(ChannelActivityUpdateOutcome.ADVANCED, outcome)
        assertEquals(1, events.size)
    }

    @Test
    fun rejectsWrongEventTypeWithoutCallingHandler() {
        assertRejectedWithoutDispatch(
            VALID_EVENT.replace("communications.message_created.v1", "servers.channel_deleted.v1")
        )
    }

    @Test
    fun rejectsInvalidBodiesWithoutCallingHandler() {
        listOf(
                "not-json",
                VALID_EVENT + " {}",
                VALID_EVENT.replace("\"sequence\":\"7\"", "\"sequence\":7"),
                VALID_EVENT.replace("\"sequence\":\"7\"", "\"sequence\":\"7\",\"sequence\":\"8\""),
            )
            .forEach(::assertRejectedWithoutDispatch)
    }

    @Test
    fun convertsPermanentApplicationFailureToNonRequeueRejection() {
        val permanent =
            PermanentChannelActivityException(
                "channel/server conflict",
                IllegalStateException("conflict"),
            )
        val consumer =
            ChannelActivityConsumer(objectMapper, ChannelActivityHandler { throw permanent })

        val thrown =
            assertFailsWith<AmqpRejectAndDontRequeueException> {
                consumer.consume(VALID_EVENT.toByteArray())
            }

        assertSame(permanent, thrown.cause)
    }

    @Test
    fun letsTransientFailureReachRetryInterceptor() {
        val transient = TransientDataAccessResourceException("database unavailable")
        val consumer =
            ChannelActivityConsumer(objectMapper, ChannelActivityHandler { throw transient })

        val thrown =
            assertFailsWith<TransientDataAccessResourceException> {
                consumer.consume(VALID_EVENT.toByteArray())
            }

        assertSame(transient, thrown)
    }

    private fun assertRejectedWithoutDispatch(body: String) {
        var calls = 0
        val consumer =
            ChannelActivityConsumer(
                objectMapper,
                ChannelActivityHandler {
                    calls += 1
                    ChannelActivityUpdateOutcome.ADVANCED
                },
            )

        assertFailsWith<AmqpRejectAndDontRequeueException> { consumer.consume(body.toByteArray()) }
        assertEquals(0, calls)
    }

    companion object {
        private val VALID_EVENT =
            """
            {
              "id":"00000000-0000-0000-0000-000000000005",
              "type":"communications.message_created.v1",
              "occurred_at":"2025-01-02T03:04:06Z",
              "payload":{
                "server_id":"00000000-0000-0000-0000-000000000001",
                "channel_id":"00000000-0000-0000-0000-000000000002",
                "message_id":"00000000-0000-0000-0000-000000000003",
                "author_id":"00000000-0000-0000-0000-000000000004",
                "sequence":"7",
                "created_at":"2025-01-02T03:04:05Z"
              }
            }
            """
                .trimIndent()
    }
}
