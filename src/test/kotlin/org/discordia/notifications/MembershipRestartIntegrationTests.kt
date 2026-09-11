package org.discordia.notifications

import java.nio.charset.StandardCharsets
import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.config.MembershipTopology
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.rabbit.core.RabbitAdmin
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
class MembershipRestartIntegrationTests {

    @Test
    fun restartPreservesProjectionAndFencesDelayedOldJoin() {
        startContext().use { first ->
            val jdbc = first.getBean(JdbcTemplate::class.java)
            val rabbitAdmin = first.getBean(RabbitAdmin::class.java)
            clearProjection(jdbc, rabbitAdmin)
            awaitMembershipListener(first)

            publish(
                first,
                event(OLD_MEMBERSHIP_ID, present = true, version = 3, changedAt = TIME_3),
            )
            await("initial membership before restart") {
                scope(jdbc, OLD_MEMBERSHIP_ID) == Scope(3, true)
            }
            publish(
                first,
                event(OLD_MEMBERSHIP_ID, present = false, version = 4, changedAt = TIME_4),
            )
            await("departure before restart") { scope(jdbc, OLD_MEMBERSHIP_ID) == Scope(4, false) }
            publish(
                first,
                event(NEW_MEMBERSHIP_ID, present = true, version = 5, changedAt = TIME_5),
            )
            await("new incarnation before restart") {
                scope(jdbc, NEW_MEMBERSHIP_ID) == Scope(5, true)
            }
        }

        startContext().use { restarted ->
            val jdbc = restarted.getBean(JdbcTemplate::class.java)
            val rabbitAdmin = restarted.getBean(RabbitAdmin::class.java)
            val rabbitTemplate = restarted.getBean(RabbitTemplate::class.java)

            assertEquals(Scope(4, false), scope(jdbc, OLD_MEMBERSHIP_ID))
            assertEquals(Scope(5, true), scope(jdbc, NEW_MEMBERSHIP_ID))

            awaitMembershipListener(restarted)
            publish(
                restarted,
                event(OLD_MEMBERSHIP_ID, present = true, version = 3, changedAt = TIME_3),
            )
            await("delayed old join consumption") {
                rabbitAdmin.getQueueInfo(MembershipTopology.QUEUE)?.messageCount == 0L
            }
            val listener = listenerContainer(restarted)
            listener.stop()
            await("membership listener to stop") {
                !listener.isRunning && listener.activeConsumerCount == 0
            }

            assertEquals(Scope(4, false), scope(jdbc, OLD_MEMBERSHIP_ID))
            assertEquals(Scope(5, true), scope(jdbc, NEW_MEMBERSHIP_ID))
            assertNull(rabbitTemplate.receive(MembershipTopology.DEAD_LETTER_QUEUE))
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

    private fun clearProjection(jdbc: JdbcTemplate, rabbitAdmin: RabbitAdmin) {
        jdbc.update("DELETE FROM channel_reads")
        jdbc.update("DELETE FROM membership_read_scopes")
        jdbc.update("DELETE FROM channel_activity")
        rabbitAdmin.purgeQueue(MembershipTopology.QUEUE, false)
        rabbitAdmin.purgeQueue(MembershipTopology.DEAD_LETTER_QUEUE, false)
    }

    private fun awaitMembershipListener(context: ConfigurableApplicationContext) {
        val listener = listenerContainer(context)
        await("membership listener startup") {
            listener.isRunning && listener.isActive && listener.activeConsumerCount > 0
        }
    }

    private fun listenerContainer(
        context: ConfigurableApplicationContext
    ): SimpleMessageListenerContainer =
        context
            .getBean(RabbitListenerEndpointRegistry::class.java)
            .getListenerContainer(MembershipTopology.LISTENER_ID) as? SimpleMessageListenerContainer
            ?: error("Membership listener container is not registered")

    private fun publish(context: ConfigurableApplicationContext, json: String) {
        val properties = MessageProperties()
        properties.contentType = MessageProperties.CONTENT_TYPE_JSON
        context
            .getBean(RabbitTemplate::class.java)
            .send(
                MembershipTopology.EVENTS_EXCHANGE,
                MembershipTopology.ROUTING_KEY,
                Message(json.toByteArray(StandardCharsets.UTF_8), properties),
            )
    }

    private fun scope(jdbc: JdbcTemplate, membershipId: UUID): Scope? =
        jdbc
            .query(
                "SELECT access_version, is_active FROM membership_read_scopes WHERE membership_id = ?",
                { row, _ -> Scope(row.getLong(1), row.getBoolean(2)) },
                membershipId,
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

    private fun event(
        membershipId: UUID,
        present: Boolean,
        version: Long,
        changedAt: Instant,
    ): String =
        """
        {
          "id":"${UUID.randomUUID()}",
          "type":"servers.membership_changed.v1",
          "occurred_at":"$changedAt",
          "payload":{
            "server_id":"$SERVER_ID",
            "user_id":"$USER_ID",
            "membership_id":"$membershipId",
            "present":$present,
            "access_version":$version,
            "actor_id":"$ACTOR_ID",
            "changed_at":"$changedAt"
          }
        }
        """
            .trimIndent()

    private data class Scope(val version: Long, val active: Boolean)

    companion object {
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val OLD_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val NEW_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val ACTOR_ID = UUID.fromString("00000000-0000-0000-0000-000000000005")
        private val TIME_3 = Instant.parse("2025-01-02T03:04:03Z")
        private val TIME_4 = Instant.parse("2025-01-02T03:04:04Z")
        private val TIME_5 = Instant.parse("2025-01-02T03:04:05Z")

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_membership_restart_test")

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
