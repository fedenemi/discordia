package org.discordia.notifications

import java.nio.charset.StandardCharsets
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.config.AmqpTopology
import org.discordia.notifications.contract.ChannelStateDeletedPayload
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.springframework.amqp.core.Binding
import org.springframework.amqp.core.BindingBuilder
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.core.Queue
import org.springframework.amqp.core.TopicExchange
import org.springframework.amqp.rabbit.core.RabbitAdmin
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.boot.WebApplicationType
import org.springframework.boot.builder.SpringApplicationBuilder
import org.springframework.context.ConfigurableApplicationContext
import org.springframework.jdbc.core.JdbcTemplate
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

@Testcontainers(disabledWithoutDocker = true)
class ChannelDeletionRestartIntegrationTests {

    @Test
    fun unpublishedAcknowledgementRetainsItsIdAndSourceAfterRestart() {
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()
        val ackQueue = "dis167.restart.ack.${UUID.randomUUID()}"
        var pendingAckId: UUID? = null

        startContext().use { first ->
            val jdbc = first.getBean(JdbcTemplate::class.java)
            jdbc.update("DELETE FROM channel_deletion_acks")
            jdbc.update("DELETE FROM channel_reads")
            jdbc.update("DELETE FROM membership_read_scopes")
            jdbc.update("DELETE FROM channel_activity")
            val deletionBinding =
                assertNotNull(
                    first.getBeansOfType(Binding::class.java).values.singleOrNull {
                        it.exchange == AmqpTopology.EVENTS_EXCHANGE &&
                            it.routingKey == EventTypes.CHANNEL_DELETED
                    },
                    "Channel deletion request binding is missing",
                )
            assertNotNull(
                first
                    .getBean(RabbitAdmin::class.java)
                    .getQueueProperties(assertNotNull(deletionBinding.destination)),
                "Channel deletion listener queue is missing",
            )
            publish(first, request(requestId, channelId))
            await("pending acknowledgement before restart") {
                ack(jdbc, channelId)?.status == "pending"
            }
            val pending = assertNotNull(ack(jdbc, channelId))
            pendingAckId = pending.eventId
            assertNull(pending.publishedAt)
            assertEquals(0, readCount(jdbc, channelId))
        }

        startContext().use { restarted ->
            val admin = restarted.getBean(RabbitAdmin::class.java)
            val queue = Queue(ackQueue, true, false, false)
            admin.declareQueue(queue)
            admin.declareBinding(
                BindingBuilder.bind(queue)
                    .to(TopicExchange(AmqpTopology.EVENTS_EXCHANGE))
                    .with(EventTypes.CHANNEL_STATE_DELETED)
            )
            try {
                val rabbit = restarted.getBean(RabbitTemplate::class.java)
                var received: Message? = null
                await("acknowledgement after restart", Duration.ofSeconds(30)) {
                    received = rabbit.receive(ackQueue)
                    received != null
                }
                val event =
                    restarted
                        .getBean(ObjectMapper::class.java)
                        .readValue(
                            String(assertNotNull(received).body, StandardCharsets.UTF_8),
                            ACK_TYPE,
                        )
                val jdbc = restarted.getBean(JdbcTemplate::class.java)
                await("published acknowledgement status") {
                    ack(jdbc, channelId)?.status == "published"
                }
                assertEquals(pendingAckId, event.id)
                assertEquals(requestId, event.payload.sourceEventId)
                assertEquals(channelId, event.payload.channelId)
                assertEquals(0, readCount(jdbc, channelId))
            } finally {
                admin.deleteQueue(ackQueue)
            }
        }
    }

    private fun startContext(): ConfigurableApplicationContext =
        SpringApplicationBuilder(NotificationsApplication::class.java)
            .web(WebApplicationType.NONE)
            .properties(
                mapOf(
                    "DATABASE_HOST" to postgres.host,
                    "DATABASE_PORT" to postgres.firstMappedPort,
                    "DATABASE_NAME" to postgres.databaseName,
                    "DATABASE_USER" to postgres.username,
                    "DATABASE_PASSWORD" to postgres.password,
                    "RABBITMQ_HOST" to rabbitmq.host,
                    "RABBITMQ_PORT" to rabbitmq.amqpPort,
                    "RABBITMQ_USER" to "guest",
                    "RABBITMQ_PASSWORD" to "guest",
                    "SMTP_HOST" to "127.0.0.1",
                    "SMTP_PORT" to 3025,
                )
            )
            .run()

    private fun publish(context: ConfigurableApplicationContext, json: String) {
        val properties = MessageProperties()
        properties.contentType = MessageProperties.CONTENT_TYPE_JSON
        context
            .getBean(RabbitTemplate::class.java)
            .send(
                AmqpTopology.EVENTS_EXCHANGE,
                EventTypes.CHANNEL_DELETED,
                Message(json.toByteArray(StandardCharsets.UTF_8), properties),
            )
    }

    private fun request(eventId: UUID, channelId: UUID): String =
        """{"id":"$eventId","type":"servers.channel_deleted.v1","occurred_at":"$TIME","payload":{"server_id":"$SERVER_ID","channel_id":"$channelId","access_version":3,"requested_at":"$TIME"}}"""

    private fun ack(jdbc: JdbcTemplate, channelId: UUID): Ack? =
        jdbc
            .query(
                """
                SELECT event_id, publication_status, published_at
                FROM channel_deletion_acks WHERE channel_id = ?
                """
                    .trimIndent(),
                { row, _ ->
                    Ack(
                        row.getObject("event_id", UUID::class.java),
                        row.getString("publication_status"),
                        row.getObject("published_at", OffsetDateTime::class.java)?.toInstant(),
                    )
                },
                channelId,
            )
            .singleOrNull()

    private fun readCount(jdbc: JdbcTemplate, channelId: UUID): Int =
        assertNotNull(
            jdbc.queryForObject(
                "SELECT count(*) FROM channel_reads WHERE channel_id = ?",
                Int::class.java,
                channelId,
            )
        )

    private fun await(
        description: String,
        timeout: Duration = Duration.ofSeconds(10),
        condition: () -> Boolean,
    ) {
        val deadline = System.nanoTime() + timeout.toNanos()
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(25)
        }
        assertTrue(condition(), "Timed out waiting for $description")
    }

    private data class Ack(val eventId: UUID, val status: String, val publishedAt: Instant?)

    companion object {
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val TIME = Instant.parse("2025-01-02T03:04:05Z")
        private val ACK_TYPE =
            object : TypeReference<EventEnvelope<ChannelStateDeletedPayload>>() {}
        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_deletion_restart_test")

        @Container
        @JvmField
        val rabbitmq = RabbitMQContainer(DockerImageName.parse("rabbitmq:4.3.5-alpine"))

        @JvmStatic
        @BeforeAll
        fun migrateSchema() {
            Flyway.configure()
                .dataSource(postgres.jdbcUrl, postgres.username, postgres.password)
                .locations("classpath:db/migration")
                .placeholders(mapOf("runtime_role" to postgres.username))
                .load()
                .migrate()
        }
    }
}
