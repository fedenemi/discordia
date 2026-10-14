package org.discordia.notifications

import java.nio.charset.StandardCharsets
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import org.discordia.notifications.application.ChannelActivityHandler
import org.discordia.notifications.application.ChannelActivityUpdateOutcome
import org.discordia.notifications.application.ChannelNotFoundException
import org.discordia.notifications.application.ChannelReadStore
import org.discordia.notifications.application.MembershipHandler
import org.discordia.notifications.application.MembershipUpdateOutcome
import org.discordia.notifications.application.ServerDeletionHandler
import org.discordia.notifications.config.AmqpTopology
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MembershipChangedPayload
import org.discordia.notifications.contract.MessageCreatedPayload
import org.discordia.notifications.contract.ServerDeletedEvent
import org.discordia.notifications.contract.ServerDeletedPayload
import org.discordia.notifications.contract.ServerStateDeletedEvent
import org.discordia.notifications.contract.ServerStateDeletedPayload
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.amqp.core.Binding
import org.springframework.amqp.core.BindingBuilder
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.core.Queue
import org.springframework.amqp.core.TopicExchange
import org.springframework.amqp.rabbit.core.RabbitAdmin
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.context.ApplicationContext
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

@SpringBootTest(
    properties =
        [
            "discordia.channel-read.enabled=true",
            "discordia.channel-read.service-credential=fixture-credential",
        ]
)
@Testcontainers(disabledWithoutDocker = true)
class ServerDeletionWorkflowIntegrationTests {
    @Autowired private lateinit var admin: RabbitAdmin
    @Autowired private lateinit var rabbit: RabbitTemplate
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var context: ApplicationContext
    @Autowired private lateinit var activity: ChannelActivityHandler
    @Autowired private lateinit var memberships: MembershipHandler
    @Autowired private lateinit var reads: ChannelReadStore
    @Autowired private lateinit var deletion: ServerDeletionHandler

    private lateinit var acknowledgementQueue: String
    private lateinit var deletionQueue: String
    private lateinit var deadLetterQueue: String

    @BeforeEach
    fun resetStateAndDeclareProbeQueue() {
        jdbc.update("DELETE FROM server_deletions")
        jdbc.update("DELETE FROM unread_publication_outbox")
        jdbc.update("DELETE FROM channel_deletion_acks")
        jdbc.update("DELETE FROM channel_reads")
        jdbc.update("DELETE FROM membership_read_scopes")
        jdbc.update("DELETE FROM channel_activity")

        val bindings = context.getBeansOfType(Binding::class.java).values
        val input =
            assertNotNull(
                bindings.singleOrNull {
                    it.exchange == AmqpTopology.EVENTS_EXCHANGE &&
                        it.routingKey == EventTypes.SERVER_DELETED
                }
            )
        deletionQueue = assertNotNull(input.destination)
        val declaration =
            assertNotNull(
                context.getBeansOfType(Queue::class.java).values.singleOrNull {
                    it.name == deletionQueue
                }
            )
        val deadLetterRoutingKey =
            assertNotNull(declaration.arguments["x-dead-letter-routing-key"] as? String)
        deadLetterQueue =
            assertNotNull(
                bindings
                    .singleOrNull {
                        it.exchange == AmqpTopology.DEAD_LETTER_EXCHANGE &&
                            it.routingKey == deadLetterRoutingKey
                    }
                    ?.destination
            )
        admin.purgeQueue(deletionQueue, false)
        admin.purgeQueue(deadLetterQueue, false)

        acknowledgementQueue = "dis227.ack.${UUID.randomUUID()}"
        val queue = Queue(acknowledgementQueue, true, false, false)
        admin.declareQueue(queue)
        admin.declareBinding(
            BindingBuilder.bind(queue)
                .to(TopicExchange(AmqpTopology.EVENTS_EXCHANGE))
                .with(EventTypes.SERVER_STATE_DELETED)
        )
    }

    @AfterEach
    fun removeProbeQueue() {
        if (::acknowledgementQueue.isInitialized) admin.deleteQueue(acknowledgementQueue)
    }

    @Test
    fun purgesOnlyTheTargetServerAndPublishesOneCorrelatedAcknowledgement() {
        seedServer(TARGET_SERVER, TARGET_CHANNEL, TARGET_MEMBERSHIP, TARGET_USER)
        seedServer(OTHER_SERVER, OTHER_CHANNEL, OTHER_MEMBERSHIP, OTHER_USER)
        val sourceEventId = UUID.randomUUID()
        val request = request(sourceEventId, TARGET_SERVER)

        publish(request)

        val acknowledgement = awaitAcknowledgement()
        assertEquals(sourceEventId, acknowledgement.payload.sourceEventId)
        assertEquals(TARGET_SERVER, acknowledgement.payload.serverId)
        assertEquals(0, projectedRows(TARGET_SERVER))
        assertEquals(5, projectedRows(OTHER_SERVER))
        val fence = assertNotNull(fence(TARGET_SERVER))
        assertEquals("published", fence.status)
        assertEquals(acknowledgement.id, fence.ackEventId)

        publish(request)
        await("exact replay to drain") { queueDepth(deletionQueue) == 0L }
        assertEquals(fence, fence(TARGET_SERVER))
        assertNull(rabbit.receive(acknowledgementQueue))

        val conflict = request(UUID.randomUUID(), TARGET_SERVER)
        publish(conflict)
        assertEquals(conflict, String(awaitMessage(deadLetterQueue).body, StandardCharsets.UTF_8))
    }

    @Test
    fun terminalFenceRejectsLateActivityMembershipAndReads() {
        val sourceEventId = UUID.randomUUID()
        publish(request(sourceEventId, TARGET_SERVER))
        awaitAcknowledgement()

        val activityOutcome =
            activity.handle(
                EventEnvelope(
                    id = UUID.randomUUID(),
                    type = EventTypes.MESSAGE_CREATED,
                    occurredAt = TIME,
                    payload =
                        MessageCreatedPayload(
                            serverId = TARGET_SERVER,
                            channelId = TARGET_CHANNEL,
                            messageId = UUID.randomUUID(),
                            authorId = TARGET_USER,
                            sequence = 1,
                            createdAt = TIME,
                        ),
                )
            )
        val membershipOutcome =
            memberships.handle(
                EventEnvelope(
                    id = UUID.randomUUID(),
                    type = EventTypes.MEMBERSHIP_CHANGED,
                    occurredAt = TIME,
                    payload =
                        MembershipChangedPayload(
                            serverId = TARGET_SERVER,
                            userId = TARGET_USER,
                            membershipId = TARGET_MEMBERSHIP,
                            present = true,
                            accessVersion = 10,
                            actorId = STAFF_ID,
                            changedAt = TIME,
                        ),
                )
            )

        assertEquals(ChannelActivityUpdateOutcome.UNCHANGED, activityOutcome)
        assertEquals(MembershipUpdateOutcome.UNCHANGED, membershipOutcome)
        assertFailsWith<ChannelNotFoundException> {
            reads.advance(TARGET_USER, TARGET_SERVER, TARGET_MEMBERSHIP, TARGET_CHANNEL, 1)
        }
        assertEquals(0, projectedRows(TARGET_SERVER))
    }

    @Test
    fun concurrentProjectionWritesEitherCommitBeforeTheFenceAndArePurgedOrBecomeNoOps() {
        seedServer(TARGET_SERVER, TARGET_CHANNEL, TARGET_MEMBERSHIP, TARGET_USER)
        val sourceEventId = UUID.randomUUID()
        val start = CountDownLatch(1)

        Executors.newFixedThreadPool(3).use { executor ->
            val tasks =
                listOf(
                    executor.submit(
                        Callable {
                            start.await()
                            deletion.handle(deletionEvent(sourceEventId))
                        }
                    ),
                    executor.submit(
                        Callable {
                            start.await()
                            activity.handle(messageEvent(sequence = 99))
                        }
                    ),
                    executor.submit(
                        Callable {
                            start.await()
                            memberships.handle(membershipEvent(accessVersion = 10))
                        }
                    ),
                )
            start.countDown()
            tasks.forEach { it.get() }
        }

        val acknowledgement = awaitAcknowledgement()
        assertEquals(sourceEventId, acknowledgement.payload.sourceEventId)
        assertEquals(0, projectedRows(TARGET_SERVER))
    }

    private fun deletionEvent(eventId: UUID) =
        ServerDeletedEvent(
            id = eventId,
            type = EventTypes.SERVER_DELETED,
            occurredAt = TIME,
            payload =
                ServerDeletedPayload(
                    serverId = TARGET_SERVER,
                    accessVersion = 9,
                    requestedByUserId = STAFF_ID,
                    requestedAt = TIME,
                ),
        )

    private fun messageEvent(sequence: Long) =
        EventEnvelope(
            id = UUID.randomUUID(),
            type = EventTypes.MESSAGE_CREATED,
            occurredAt = TIME,
            payload =
                MessageCreatedPayload(
                    serverId = TARGET_SERVER,
                    channelId = TARGET_CHANNEL,
                    messageId = UUID.randomUUID(),
                    authorId = TARGET_USER,
                    sequence = sequence,
                    createdAt = TIME,
                ),
        )

    private fun membershipEvent(accessVersion: Long) =
        EventEnvelope(
            id = UUID.randomUUID(),
            type = EventTypes.MEMBERSHIP_CHANGED,
            occurredAt = TIME,
            payload =
                MembershipChangedPayload(
                    serverId = TARGET_SERVER,
                    userId = TARGET_USER,
                    membershipId = UUID.randomUUID(),
                    present = true,
                    accessVersion = accessVersion,
                    actorId = STAFF_ID,
                    changedAt = TIME,
                ),
        )

    private fun seedServer(serverId: UUID, channelId: UUID, membershipId: UUID, userId: UUID) {
        jdbc.update(
            "INSERT INTO channel_activity(channel_id, server_id, latest_message_sequence, latest_message_at) VALUES (?, ?, 7, now())",
            channelId,
            serverId,
        )
        jdbc.update(
            "INSERT INTO membership_read_scopes(membership_id, server_id, user_id, access_version, changed_at) VALUES (?, ?, ?, 1, now())",
            membershipId,
            serverId,
            userId,
        )
        jdbc.update(
            "INSERT INTO channel_reads(membership_id, channel_id, server_id, read_sequence, read_at) VALUES (?, ?, ?, 3, now())",
            membershipId,
            channelId,
            serverId,
        )
        jdbc.update(
            "INSERT INTO channel_deletion_acks(event_id, channel_id, server_id, received_at, updated_at) VALUES (?, ?, ?, now(), now())",
            UUID.randomUUID(),
            channelId,
            serverId,
        )
        jdbc.update(
            """
            INSERT INTO unread_publication_outbox(
                change, server_id, channel_id, scope_epoch, scope_revision, publication_id,
                occurred_at, published_revision, published_at, attempt_count
            ) VALUES ('channel_activity', ?, ?, ?, 1, ?, now(), 1, now(), 0)
            """
                .trimIndent(),
            serverId,
            channelId,
            UUID.randomUUID(),
            UUID.randomUUID(),
        )
    }

    private fun projectedRows(serverId: UUID): Int =
        listOf(
                "channel_reads",
                "channel_deletion_acks",
                "channel_activity",
                "membership_read_scopes",
                "unread_publication_outbox",
            )
            .sumOf { table ->
                assertNotNull(
                    jdbc.queryForObject(
                        "SELECT count(*) FROM $table WHERE server_id = ?",
                        Int::class.java,
                        serverId,
                    )
                )
            }

    private fun fence(serverId: UUID): Fence? =
        jdbc
            .query(
                "SELECT ack_event_id, status FROM server_deletions WHERE server_id = ?",
                { result, _ ->
                    Fence(
                        ackEventId = result.getObject("ack_event_id", UUID::class.java),
                        status = result.getString("status"),
                    )
                },
                serverId,
            )
            .singleOrNull()

    private fun publish(json: String) {
        val properties = MessageProperties()
        properties.contentType = MessageProperties.CONTENT_TYPE_JSON
        rabbit.send(
            AmqpTopology.EVENTS_EXCHANGE,
            EventTypes.SERVER_DELETED,
            Message(json.toByteArray(StandardCharsets.UTF_8), properties),
        )
    }

    private fun request(eventId: UUID, serverId: UUID): String =
        """{"id":"$eventId","type":"servers.server_deleted.v1","occurred_at":"$TIME","payload":{"server_id":"$serverId","access_version":9,"requested_by_user_id":"$STAFF_ID","requested_at":"$TIME"}}"""

    private fun awaitAcknowledgement(): ServerStateDeletedEvent {
        val message = awaitMessage(acknowledgementQueue, LONG_TIMEOUT)
        val event =
            mapper.readValue(String(message.body, StandardCharsets.UTF_8), ACKNOWLEDGEMENT_TYPE)
        await("acknowledgement publication commit", LONG_TIMEOUT) {
            fence(event.payload.serverId)?.status == "published"
        }
        return event
    }

    private fun awaitMessage(queue: String, timeout: Duration = DEFAULT_TIMEOUT): Message {
        var received: Message? = null
        await("message on $queue", timeout) {
            received = rabbit.receive(queue)
            received != null
        }
        return assertNotNull(received)
    }

    private fun await(
        description: String,
        timeout: Duration = DEFAULT_TIMEOUT,
        check: () -> Boolean,
    ) {
        val deadline = System.nanoTime() + timeout.toNanos()
        while (System.nanoTime() < deadline) {
            if (check()) return
            Thread.sleep(25)
        }
        kotlin.test.assertTrue(check(), "Timed out waiting for $description")
    }

    private fun queueDepth(queue: String): Long? =
        (admin.getQueueProperties(queue)?.get(RabbitAdmin.QUEUE_MESSAGE_COUNT) as? Number)?.toLong()

    private data class Fence(val ackEventId: UUID, val status: String)

    companion object {
        private val TARGET_SERVER = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val OTHER_SERVER = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val TARGET_CHANNEL = UUID.fromString("00000000-0000-0000-0000-000000000011")
        private val OTHER_CHANNEL = UUID.fromString("00000000-0000-0000-0000-000000000012")
        private val TARGET_MEMBERSHIP = UUID.fromString("00000000-0000-0000-0000-000000000021")
        private val OTHER_MEMBERSHIP = UUID.fromString("00000000-0000-0000-0000-000000000022")
        private val TARGET_USER = UUID.fromString("00000000-0000-0000-0000-000000000031")
        private val OTHER_USER = UUID.fromString("00000000-0000-0000-0000-000000000032")
        private val STAFF_ID = UUID.fromString("00000000-0000-0000-0000-000000000041")
        private val TIME = Instant.parse("2025-01-02T03:04:05Z")
        private val DEFAULT_TIMEOUT = Duration.ofSeconds(10)
        private val LONG_TIMEOUT = Duration.ofSeconds(30)
        private val ACKNOWLEDGEMENT_TYPE =
            object : TypeReference<EventEnvelope<ServerStateDeletedPayload>>() {}

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_server_deletion_test")

        @Container
        @JvmField
        val rabbitmq = RabbitMQContainer(DockerImageName.parse("rabbitmq:4.3.5-alpine"))

        @JvmStatic
        @DynamicPropertySource
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("DATABASE_HOST", postgres::getHost)
            registry.add("DATABASE_PORT", postgres::getFirstMappedPort)
            registry.add("DATABASE_NAME", postgres::getDatabaseName)
            registry.add("DATABASE_USER", postgres::getUsername)
            registry.add("DATABASE_PASSWORD", postgres::getPassword)
            registry.add("spring.flyway.enabled") { true }
            registry.add("spring.flyway.user", postgres::getUsername)
            registry.add("spring.flyway.password", postgres::getPassword)
            registry.add("spring.flyway.placeholders.runtime_role", postgres::getUsername)
            registry.add("RABBITMQ_HOST", rabbitmq::getHost)
            registry.add("RABBITMQ_PORT", rabbitmq::getAmqpPort)
            registry.add("RABBITMQ_USER") { "guest" }
            registry.add("RABBITMQ_PASSWORD") { "guest" }
            registry.add("SMTP_HOST") { "127.0.0.1" }
            registry.add("SMTP_PORT") { 3025 }
        }
    }
}
