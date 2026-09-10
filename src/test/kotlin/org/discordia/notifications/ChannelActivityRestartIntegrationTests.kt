package org.discordia.notifications

import java.nio.charset.StandardCharsets
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.discordia.notifications.config.ChannelActivityTopology
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.boot.WebApplicationType
import org.springframework.boot.builder.SpringApplicationBuilder
import org.springframework.context.ConfigurableApplicationContext
import org.springframework.jdbc.core.JdbcTemplate
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName

@Testcontainers(disabledWithoutDocker = true)
class ChannelActivityRestartIntegrationTests {

    @Test
    fun restartRetainsStateAndContinuesApplyingMonotonicSequenceRules() {
        startContext().use { first ->
            val jdbc = first.getBean(JdbcTemplate::class.java)
            jdbc.update("DELETE FROM channel_activity")

            publish(first, event(sequence = 7, createdAt = TIME_7))
            await("initial activity before restart") { readSequence(jdbc) == 7L }
        }

        startContext().use { restarted ->
            val jdbc = restarted.getBean(JdbcTemplate::class.java)

            assertEquals(7L, readSequence(jdbc))
            publish(restarted, event(sequence = 6, createdAt = LATER_TIME))
            stopListener(restarted)
            assertEquals(7L, readSequence(jdbc))

            startListener(restarted)
            publish(restarted, event(sequence = 9, createdAt = TIME_9))
            await("newer activity after restart") { readSequence(jdbc) == 9L }
            assertEquals(TIME_9, readTimestamp(jdbc))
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
                ChannelActivityTopology.EVENTS_EXCHANGE,
                ChannelActivityTopology.ROUTING_KEY,
                Message(json.toByteArray(StandardCharsets.UTF_8), properties),
            )
    }

    private fun listenerContainer(
        context: ConfigurableApplicationContext
    ): SimpleMessageListenerContainer =
        context
            .getBean(RabbitListenerEndpointRegistry::class.java)
            .getListenerContainer(ChannelActivityTopology.LISTENER_ID)
            as? SimpleMessageListenerContainer
            ?: error("Channel activity listener container is not registered")

    private fun stopListener(context: ConfigurableApplicationContext) {
        val listener = listenerContainer(context)
        listener.stop()
        await("channel activity listener to stop") {
            !listener.isRunning && listener.activeConsumerCount == 0
        }
    }

    private fun startListener(context: ConfigurableApplicationContext) {
        val listener = listenerContainer(context)
        listener.start()
        await("channel activity listener to have an active consumer") {
            listener.isRunning && listener.isActive && listener.activeConsumerCount > 0
        }
    }

    private fun readSequence(jdbc: JdbcTemplate): Long? =
        jdbc
            .query(
                "SELECT latest_message_sequence FROM channel_activity WHERE channel_id = ?",
                { result, _ -> result.getLong(1) },
                CHANNEL_ID,
            )
            .singleOrNull()

    private fun readTimestamp(jdbc: JdbcTemplate): Instant? =
        jdbc
            .query(
                "SELECT latest_message_at FROM channel_activity WHERE channel_id = ?",
                { result, _ -> result.getObject(1, OffsetDateTime::class.java).toInstant() },
                CHANNEL_ID,
            )
            .singleOrNull()

    private fun await(description: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + Duration.ofSeconds(8).toNanos()
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(25)
        }
        assertTrue(condition(), "Timed out waiting for $description")
    }

    private fun event(sequence: Long, createdAt: Instant): String =
        """
        {
          "id":"${UUID.randomUUID()}",
          "type":"communications.message_created.v1",
          "occurred_at":"$createdAt",
          "payload":{
            "server_id":"$SERVER_ID",
            "channel_id":"$CHANNEL_ID",
            "message_id":"${UUID.randomUUID()}",
            "author_id":"$AUTHOR_ID",
            "sequence":"$sequence",
            "created_at":"$createdAt"
          }
        }
        """
            .trimIndent()

    companion object {
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val AUTHOR_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val TIME_7 = Instant.parse("2025-01-02T03:04:07Z")
        private val TIME_9 = Instant.parse("2025-01-02T03:04:09Z")
        private val LATER_TIME = Instant.parse("2025-01-04T00:00:00Z")

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_restart_test")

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
