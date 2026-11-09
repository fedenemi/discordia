package org.discordia.notifications

import java.time.Duration
import kotlin.test.*
import org.discordia.notifications.config.MessageMentionsTopology
import org.discordia.notifications.health.MessageMentionsListenerHealthIndicator
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.amqp.core.Message
import org.springframework.amqp.rabbit.core.RabbitAdmin
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.health.contributor.Status
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.test.annotation.DirtiesContext
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName

/** Real broker intake, exhaustion/requeue and restart; no Docker-unavailable skip is permitted. */
@SpringBootTest
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
@Timeout(90)
class MessageMentionsRabbitIntegrationTests {
    @Autowired private lateinit var template: RabbitTemplate
    @Autowired private lateinit var admin: RabbitAdmin
    @Autowired private lateinit var listeners: RabbitListenerEndpointRegistry
    @Autowired private lateinit var health: MessageMentionsListenerHealthIndicator

    @BeforeEach
    fun reset() {
        listener().stop()
        admin.purgeQueue(MessageMentionsTopology.QUEUE, false)
        admin.purgeQueue(MessageMentionsTopology.DEAD_LETTER_QUEUE, false)
        database.clear()
        listener().start()
    }

    @Test
    fun lagBeyondTheRetryRoundRemainsDeliverableOnceSourceProjectionsArrive() {
        publish(fixture())
        Thread.sleep(8_500) // Existing retry round is 1+2+4 seconds; the delivery must survive it.
        assertEquals(0, rows())
        assertNull(template.receive(MessageMentionsTopology.DEAD_LETTER_QUEUE, 100))
        database.seedMembership()
        database.seedActivity()
        awaitUnread("delayed source projection", Duration.ofSeconds(20)) { rows() == 1 }
        assertEquals(1L, database.pendingCount())
        assertEquals(Status.UP, health.health().status)
        listener().stop()
        assertEquals(Status.DOWN, health.health().status)
        publish(fixture()) // Replay across a listener restart must keep exactly the same state.
        listener().start()
        awaitUnread("restart queue drain") {
            admin.getQueueInfo(MessageMentionsTopology.QUEUE)?.messageCount == 0L
        }
        assertEquals(1, rows())
        assertEquals(
            1L,
            database.jdbc.queryForObject(
                "SELECT scope_revision FROM unread_publication_outbox WHERE change='membership'",
                Long::class.java,
            ),
        )
    }

    @Test
    fun legacyAndIdentityConflictsAreDeadLetteredWithoutProjectionWrites() {
        database.seedMembership()
        database.seedActivity()
        publish(fixture().replace("\"recipients\"", "\"recipient_user_ids\""))
        assertNotNull(template.receive(MessageMentionsTopology.DEAD_LETTER_QUEUE, 10_000))
        publish(fixture().replace(USER.toString(), java.util.UUID.randomUUID().toString()))
        assertNotNull(template.receive(MessageMentionsTopology.DEAD_LETTER_QUEUE, 10_000))
        assertEquals(0, rows())
        assertEquals(0L, database.pendingCount())
    }

    private fun listener() =
        checkNotNull(listeners.getListenerContainer(MessageMentionsTopology.LISTENER_ID))

    private fun publish(json: String) =
        template.send(
            MessageMentionsTopology.EVENTS_EXCHANGE,
            MessageMentionsTopology.ROUTING_KEY,
            Message(json.toByteArray()),
        )

    private fun rows() =
        database.jdbc.queryForObject("SELECT count(*) FROM channel_mentions", Int::class.java)!!

    private fun fixture() =
        checkNotNull(javaClass.getResource("/contracts/dis-368/message-mentions-created.json"))
            .readText()

    companion object {
        private val database = UnreadPublicationDatabase().also { it.start() }
        private val broker =
            RabbitMQContainer(DockerImageName.parse("rabbitmq:4.3.5-alpine")).also { it.start() }

        @DynamicPropertySource
        @JvmStatic
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("DATABASE_HOST") { database.postgres.host }
            registry.add("DATABASE_PORT") { database.postgres.firstMappedPort }
            registry.add("DATABASE_NAME") { database.postgres.databaseName }
            registry.add("DATABASE_USER") { database.postgres.username }
            registry.add("DATABASE_PASSWORD") { database.postgres.password }
            registry.add("RABBITMQ_HOST") { broker.host }
            registry.add("RABBITMQ_PORT") { broker.amqpPort }
            registry.add("RABBITMQ_USER") { "guest" }
            registry.add("RABBITMQ_PASSWORD") { "guest" }
            registry.add("SMTP_HOST") { "127.0.0.1" }
            registry.add("SMTP_PORT") { 3025 }
        }

        @AfterAll
        @JvmStatic
        fun close() {
            broker.stop()
            database.close()
        }
    }
}
