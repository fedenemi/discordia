package org.discordia.notifications.messaging

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertSame
import org.discordia.notifications.application.PermanentServerDeletionException
import org.discordia.notifications.application.ServerDeletionHandler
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
class ServerDeletionConsumerTests {
    @Autowired private lateinit var mapper: ObjectMapper

    @Test
    fun dispatchesOneStrictCanonicalEvent() {
        val events = mutableListOf<Any>()
        val consumer = ServerDeletionConsumer(mapper, ServerDeletionHandler { events += it })

        consumer.consume(VALID_EVENT.toByteArray())

        assertEquals(1, events.size)
    }

    @Test
    fun rejectsMalformedWrongVersionAndDuplicateKeysWithoutDispatch() {
        listOf(
                "not-json",
                VALID_EVENT.replace("servers.server_deleted.v1", "servers.server_deleted.v2"),
                VALID_EVENT.replace("\"access_version\":9", "\"access_version\":0"),
                VALID_EVENT.replace(
                    "\"access_version\":9",
                    "\"access_version\":9,\"access_version\":10",
                ),
                VALID_EVENT + " {}",
            )
            .forEach { body ->
                var calls = 0
                val consumer = ServerDeletionConsumer(mapper, ServerDeletionHandler { calls += 1 })
                assertFailsWith<AmqpRejectAndDontRequeueException> {
                    consumer.consume(body.toByteArray())
                }
                assertEquals(0, calls)
            }
    }

    @Test
    fun mapsPermanentFailureToRejectionAndLeavesTransientFailureRetryable() {
        val permanent =
            PermanentServerDeletionException("conflict", IllegalStateException("conflict"))
        val rejected =
            assertFailsWith<AmqpRejectAndDontRequeueException> {
                ServerDeletionConsumer(mapper, ServerDeletionHandler { throw permanent })
                    .consume(VALID_EVENT.toByteArray())
            }
        assertSame(permanent, rejected.cause)

        val transient = TransientDataAccessResourceException("database unavailable")
        val thrown =
            assertFailsWith<TransientDataAccessResourceException> {
                ServerDeletionConsumer(mapper, ServerDeletionHandler { throw transient })
                    .consume(VALID_EVENT.toByteArray())
            }
        assertSame(transient, thrown)
    }

    companion object {
        private val VALID_EVENT =
            checkNotNull(
                    ServerDeletionConsumerTests::class
                        .java
                        .getResource("/contracts/dis-227/server-deleted.json")
                )
                .readText()
                .trimEnd()
    }
}
