package org.discordia.notifications.messaging

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import org.discordia.notifications.application.PermanentRecoveryEmailException
import org.discordia.notifications.application.RecoveryEmailHandler
import org.discordia.notifications.application.RecoveryEmailOutcome
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.Test
import org.springframework.amqp.AmqpRejectAndDontRequeueException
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
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
            "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
        ]
)
@Import(DisabledRabbitListenersTestConfiguration::class)
class RecoveryEmailConsumerTests {

    @Autowired private lateinit var objectMapper: ObjectMapper

    @Test
    fun parsesAndDispatchesTheExactRecoveryContract() {
        val events = mutableListOf<Any>()
        val consumer =
            RecoveryEmailConsumer(
                objectMapper,
                RecoveryEmailHandler { event ->
                    events += event
                    RecoveryEmailOutcome.SENT
                },
            )

        val outcome = consumer.consume(VALID_EVENT.toByteArray())

        assertEquals(RecoveryEmailOutcome.SENT, outcome)
        assertEquals(1, events.size)
    }

    @Test
    fun rejectsMalformedOrMismatchedEventsWithoutDispatch() {
        listOf(
                "not-json",
                VALID_EVENT + " {}",
                VALID_EVENT.replace(
                    "users.password_recovery_requested.v1",
                    "servers.membership_changed.v1",
                ),
                VALID_EVENT.replace("\"version\":1", "\"version\":0"),
                VALID_EVENT.replace("\"reset_id\":", "\"reset_id\":null,\"copy\":"),
            )
            .forEach { body ->
                var calls = 0
                val consumer =
                    RecoveryEmailConsumer(
                        objectMapper,
                        RecoveryEmailHandler {
                            calls += 1
                            RecoveryEmailOutcome.SENT
                        },
                    )

                assertFailsWith<AmqpRejectAndDontRequeueException> {
                    consumer.consume(body.toByteArray())
                }
                assertEquals(0, calls)
            }
    }

    @Test
    fun convertsPermanentApplicationFailureToNonrequeueRejection() {
        val permanent =
            PermanentRecoveryEmailException("permanent", IllegalStateException("invalid"))
        val consumer = RecoveryEmailConsumer(objectMapper, RecoveryEmailHandler { throw permanent })

        val thrown =
            assertFailsWith<AmqpRejectAndDontRequeueException> {
                consumer.consume(VALID_EVENT.toByteArray())
            }

        assertSame(permanent, thrown.cause)
    }

    companion object {
        private val VALID_EVENT =
            """
            {
              "id":"00000000-0000-0000-0000-000000000401",
              "type":"users.password_recovery_requested.v1",
              "occurred_at":"2026-09-15T12:00:00Z",
              "payload":{
                "user_id":"00000000-0000-0000-0000-000000000402",
                "reset_id":"00000000-0000-0000-0000-000000000403",
                "expires_at":"2026-09-15T13:00:00Z",
                "protected_envelope":{
                  "version":1,
                  "key_id":"recovery-key-v1",
                  "nonce":"AAAAAAAAAAAAAAAA",
                  "ciphertext":"AAAAAAAAAAAAAAAAAAAAAA"
                }
              }
            }
            """
                .trimIndent()
    }
}
