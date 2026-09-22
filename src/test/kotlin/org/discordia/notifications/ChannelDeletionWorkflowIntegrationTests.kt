package org.discordia.notifications

import java.nio.charset.StandardCharsets
import java.sql.Connection
import java.sql.Types
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import javax.sql.DataSource
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelNotFoundException
import org.discordia.notifications.application.ChannelReadStore
import org.discordia.notifications.config.AmqpTopology
import org.discordia.notifications.config.ChannelActivityTopology
import org.discordia.notifications.contract.ChannelStateDeletedEvent
import org.discordia.notifications.contract.ChannelStateDeletedPayload
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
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
class ChannelDeletionWorkflowIntegrationTests {

    @Autowired private lateinit var admin: RabbitAdmin
    @Autowired private lateinit var rabbit: RabbitTemplate
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var dataSource: DataSource
    @Autowired private lateinit var readStore: ChannelReadStore
    @Autowired private lateinit var mapper: ObjectMapper
    @Autowired private lateinit var context: ApplicationContext

    private lateinit var ackQueue: String
    private lateinit var deletionQueue: String
    private lateinit var deadLetterQueue: String

    @BeforeEach
    fun resetState() {
        jdbc.update("DELETE FROM channel_deletion_acks")
        jdbc.update("DELETE FROM channel_reads")
        jdbc.update("DELETE FROM membership_read_scopes")
        jdbc.update("DELETE FROM channel_activity")
        val bindings = context.getBeansOfType(Binding::class.java).values
        val deletionBinding =
            assertNotNull(
                bindings.singleOrNull {
                    it.exchange == AmqpTopology.EVENTS_EXCHANGE &&
                        it.routingKey == EventTypes.CHANNEL_DELETED
                },
                "Channel deletion request binding is missing",
            )
        deletionQueue = assertNotNull(deletionBinding.destination)
        val deletionQueueDeclaration =
            assertNotNull(
                context.getBeansOfType(Queue::class.java).values.singleOrNull {
                    it.name == deletionQueue
                },
                "Channel deletion queue declaration is missing",
            )
        val deadLetterRoutingKey =
            assertNotNull(
                deletionQueueDeclaration.arguments["x-dead-letter-routing-key"] as? String,
                "Channel deletion queue has no dead-letter routing key",
            )
        deadLetterQueue =
            assertNotNull(
                assertNotNull(
                        bindings.singleOrNull {
                            it.exchange == AmqpTopology.DEAD_LETTER_EXCHANGE &&
                                it.routingKey == deadLetterRoutingKey
                        },
                        "Channel deletion dead-letter binding is missing",
                    )
                    .destination
            )
        assertNotNull(
            admin.getQueueProperties(deletionQueue),
            "Channel deletion listener queue is missing",
        )
        assertNotNull(
            admin.getQueueProperties(deadLetterQueue),
            "Channel deletion dead-letter queue is missing",
        )
        admin.purgeQueue(deletionQueue, false)
        admin.purgeQueue(deadLetterQueue, false)
        ackQueue = "dis167.ack.${UUID.randomUUID()}"
        val acknowledgementQueue = Queue(ackQueue, true, false, false)
        admin.declareQueue(acknowledgementQueue)
        admin.declareBinding(
            BindingBuilder.bind(acknowledgementQueue)
                .to(TopicExchange(AmqpTopology.EVENTS_EXCHANGE))
                .with(EventTypes.CHANNEL_STATE_DELETED)
        )
    }

    @AfterEach
    fun removeAckQueue() {
        if (::ackQueue.isInitialized) admin.deleteQueue(ackQueue)
    }

    @Test
    fun emptyChannelCreatesFenceAndPublishesOneCorrelatedAcknowledgement() {
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()

        publishDeletion(request(requestId, channelId))

        val acknowledgement = awaitAcknowledgement()
        val activity = assertNotNull(activity(channelId))
        val row = assertNotNull(ack(channelId))
        assertTrue(activity.deleted)
        assertEquals(SERVER_ID, activity.serverId)
        assertEquals(requestId, activity.deletionEventId)
        assertEquals(0L, activity.sequence)
        assertNull(activity.latestMessageAt)
        assertEquals(0, readCount(channelId))
        assertEquals(row.eventId, acknowledgement.id)
        assertEquals(requestId, acknowledgement.payload.sourceEventId)
        assertEquals(SERVER_ID, acknowledgement.payload.serverId)
        assertEquals(channelId, acknowledgement.payload.channelId)
        assertEquals(row.completedAt, acknowledgement.payload.completedAt)
        assertEquals("published", row.status)
        assertNotNull(row.publishedAt)
        assertNull(rabbit.receive(ackQueue))
    }

    @Test
    fun manyReadsAreRemovedBeforeTheAcknowledgementAndTheHighWaterIsCleared() {
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()
        seedActivity(channelId)
        seedReads(channelId, 501)

        publishDeletion(request(requestId, channelId))

        val acknowledgement = awaitAcknowledgement(LONG_TIMEOUT)
        assertEquals(requestId, acknowledgement.payload.sourceEventId)
        assertEquals(0, readCount(channelId))
        val activity = assertNotNull(activity(channelId))
        assertTrue(activity.deleted)
        assertEquals(0L, activity.sequence)
        assertNull(activity.latestMessageAt)
        assertNotNull(ack(channelId))
    }

    @Test
    fun exactReplayIsHarmlessButConflictingServerAndDeletionEventAreDeadLettered() {
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()
        val original = request(requestId, channelId)
        publishDeletion(original)
        val first = awaitAcknowledgement()
        val originalAck = assertNotNull(ack(channelId))

        publishDeletion(original)
        await("exact request replay to drain") { queueDepth(deletionQueue) == 0L }
        assertEquals(originalAck, ack(channelId))
        assertNull(rabbit.receive(ackQueue))

        val conflictingEvent = request(UUID.randomUUID(), channelId)
        publishDeletion(conflictingEvent)
        assertContentEquals(
            conflictingEvent.toByteArray(StandardCharsets.UTF_8),
            awaitMessage(deadLetterQueue).body,
        )

        val conflictingServer = request(UUID.randomUUID(), channelId, UUID.randomUUID())
        publishDeletion(conflictingServer)
        assertContentEquals(
            conflictingServer.toByteArray(StandardCharsets.UTF_8),
            awaitMessage(deadLetterQueue).body,
        )
        assertEquals(first.id, ack(channelId)?.eventId)
        assertEquals(requestId, activity(channelId)?.deletionEventId)
        assertNull(rabbit.receive(ackQueue))
    }

    @Test
    fun lateMessageActivityCannotRestoreDeletedChannelState() {
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()
        seedActivity(channelId)
        publishDeletion(request(requestId, channelId))
        awaitAcknowledgement()

        publishActivity(channelId, 99)
        await("late activity delivery to drain") { queueDepth(ChannelActivityTopology.QUEUE) == 0L }

        val activity = assertNotNull(activity(channelId))
        assertTrue(activity.deleted)
        assertEquals(requestId, activity.deletionEventId)
        assertEquals(0L, activity.sequence)
        assertNull(activity.latestMessageAt)
        assertEquals(0, readCount(channelId))
    }

    @Test
    fun concurrentReadProgressCannotRecreateRowsAfterTheFence() {
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()
        seedActivity(channelId)
        val memberships = seedReads(channelId, 8)
        val start = CountDownLatch(1)

        Executors.newFixedThreadPool(9).use { executor ->
            val reads = memberships.map { (membershipId, userId) ->
                executor.submit(
                    Callable {
                        start.await()
                        try {
                            readStore.advance(userId, SERVER_ID, membershipId, 3, channelId, 8)
                        } catch (_: ChannelNotFoundException) {
                            // The fence may win the race with this previously authorized read.
                        }
                    }
                )
            }
            val deletion =
                executor.submit(
                    Callable {
                        start.await()
                        publishDeletion(request(requestId, channelId))
                    }
                )
            start.countDown()
            deletion.get()
            reads.forEach { it.get() }
        }

        awaitAcknowledgement(LONG_TIMEOUT)
        assertEquals(0, readCount(channelId))
        val (membershipId, userId) = memberships.first()
        assertFailsWith<ChannelNotFoundException> {
            readStore.advance(userId, SERVER_ID, membershipId, 3, channelId, 9)
        }
        assertEquals(0, readCount(channelId))
    }

    @Test
    fun cleanupFailureRemainsPendingAndRetriesWithoutPublishingEarly() {
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()
        seedActivity(channelId)
        seedReads(channelId, 1)
        jdbc.execute(
            """
            CREATE FUNCTION dis167_reject_cleanup() RETURNS trigger LANGUAGE plpgsql AS ${'$'}${'$'}
            BEGIN
                IF OLD.channel_id = '$channelId'::uuid THEN
                    RAISE EXCEPTION 'injected transient cleanup failure' USING ERRCODE = '40001';
                END IF;
                RETURN OLD;
            END
            ${'$'}${'$'}
            """
                .trimIndent()
        )
        jdbc.execute(
            "CREATE TRIGGER dis167_reject_cleanup BEFORE DELETE ON channel_reads " +
                "FOR EACH ROW EXECUTE FUNCTION dis167_reject_cleanup()"
        )
        try {
            publishDeletion(request(requestId, channelId))
            await("durable deletion fence") { activity(channelId)?.deleted == true }
            Thread.sleep(1500)
            assertEquals(1, readCount(channelId))
            assertNull(ack(channelId))
            assertNull(rabbit.receive(ackQueue))
        } finally {
            jdbc.execute("DROP TRIGGER IF EXISTS dis167_reject_cleanup ON channel_reads")
            jdbc.execute("DROP FUNCTION IF EXISTS dis167_reject_cleanup()")
        }

        val acknowledgement = awaitAcknowledgement(LONG_TIMEOUT)
        assertEquals(requestId, acknowledgement.payload.sourceEventId)
        assertEquals(0, readCount(channelId))
    }

    @Test
    fun failedCleanupDoesNotBlockAnotherChannelOrItsAcknowledgement() {
        val failingChannelId = UUID.fromString("00000000-0000-0000-0000-000000000100")
        val healthyChannelId = UUID.fromString("00000000-0000-0000-0000-000000000200")
        val failingRequestId = UUID.randomUUID()
        val healthyRequestId = UUID.randomUUID()
        seedActivity(failingChannelId)
        seedReads(failingChannelId, 1)
        seedActivity(healthyChannelId)
        seedReads(healthyChannelId, 1)
        jdbc.execute(
            """
            CREATE FUNCTION dis167_reject_one_cleanup() RETURNS trigger LANGUAGE plpgsql AS ${'$'}${'$'}
            BEGIN
                IF OLD.channel_id = '$failingChannelId'::uuid THEN
                    RAISE EXCEPTION 'injected channel cleanup failure' USING ERRCODE = '40001';
                END IF;
                RETURN OLD;
            END
            ${'$'}${'$'}
            """
                .trimIndent()
        )
        jdbc.execute(
            "CREATE TRIGGER dis167_reject_one_cleanup BEFORE DELETE ON channel_reads " +
                "FOR EACH ROW EXECUTE FUNCTION dis167_reject_one_cleanup()"
        )
        try {
            publishDeletion(request(failingRequestId, failingChannelId))
            await("failing deletion fence") { activity(failingChannelId)?.deleted == true }
            Thread.sleep(1500)
            assertEquals(1, readCount(failingChannelId))
            assertNull(ack(failingChannelId))

            publishDeletion(request(healthyRequestId, healthyChannelId))
            val healthyAcknowledgement = awaitAcknowledgement(LONG_TIMEOUT)
            assertEquals(healthyChannelId, healthyAcknowledgement.payload.channelId)
            assertEquals(healthyRequestId, healthyAcknowledgement.payload.sourceEventId)
            assertEquals(0, readCount(healthyChannelId))
            assertEquals(1, readCount(failingChannelId))
            assertNull(ack(failingChannelId))
        } finally {
            jdbc.execute("DROP TRIGGER IF EXISTS dis167_reject_one_cleanup ON channel_reads")
            jdbc.execute("DROP FUNCTION IF EXISTS dis167_reject_one_cleanup()")
        }

        val retriedAcknowledgement = awaitAcknowledgement(LONG_TIMEOUT)
        assertEquals(failingChannelId, retriedAcknowledgement.payload.channelId)
        assertEquals(failingRequestId, retriedAcknowledgement.payload.sourceEventId)
        assertEquals(0, readCount(failingChannelId))
    }

    @Test
    fun noAcknowledgementIsPublishedBeforeCleanupCommits() {
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()
        seedActivity(channelId)
        seedReads(channelId, 1)
        dataSource.connection.use { connection ->
            lockRead(connection, channelId)
            try {
                publishDeletion(request(requestId, channelId))
                await("deletion fence while read remains locked") {
                    activity(channelId)?.deleted == true
                }
                Thread.sleep(1500)
                assertEquals(1, readCount(channelId))
                assertNull(ack(channelId))
                assertNull(rabbit.receive(ackQueue))
            } finally {
                connection.rollback()
            }
        }

        val acknowledgement = awaitAcknowledgement(LONG_TIMEOUT)
        assertEquals(requestId, acknowledgement.payload.sourceEventId)
        assertEquals(0, readCount(channelId))
    }

    @Test
    fun unroutablePublicationStaysPendingUntilAConsumerBindingExists() {
        admin.deleteQueue(ackQueue)
        val channelId = UUID.randomUUID()
        val requestId = UUID.randomUUID()
        publishDeletion(request(requestId, channelId))

        await("pending acknowledgement after cleanup") { ack(channelId)?.status == "pending" }
        val pending = assertNotNull(ack(channelId))
        assertEquals(0, readCount(channelId))
        assertNull(pending.publishedAt)
        Thread.sleep(1500)
        assertEquals("pending", ack(channelId)?.status)

        val queue = Queue(ackQueue, true, false, false)
        admin.declareQueue(queue)
        admin.declareBinding(
            BindingBuilder.bind(queue)
                .to(TopicExchange(AmqpTopology.EVENTS_EXCHANGE))
                .with(EventTypes.CHANNEL_STATE_DELETED)
        )
        val acknowledgement = awaitAcknowledgement(LONG_TIMEOUT)
        assertEquals(pending.eventId, acknowledgement.id)
        assertEquals(requestId, acknowledgement.payload.sourceEventId)
        assertEquals("published", ack(channelId)?.status)
    }

    private fun publishDeletion(json: String) = send(EventTypes.CHANNEL_DELETED, json)

    private fun publishActivity(channelId: UUID, sequence: Long) =
        send(
            ChannelActivityTopology.ROUTING_KEY,
            """{"id":"${UUID.randomUUID()}","type":"communications.message_created.v1","occurred_at":"$TIME","payload":{"server_id":"$SERVER_ID","channel_id":"$channelId","message_id":"${UUID.randomUUID()}","author_id":"${UUID.randomUUID()}","sequence":"$sequence","created_at":"$TIME"}}""",
        )

    private fun send(routingKey: String, json: String) {
        val properties = MessageProperties()
        properties.contentType = MessageProperties.CONTENT_TYPE_JSON
        rabbit.send(
            AmqpTopology.EVENTS_EXCHANGE,
            routingKey,
            Message(json.toByteArray(StandardCharsets.UTF_8), properties),
        )
    }

    private fun request(eventId: UUID, channelId: UUID, serverId: UUID = SERVER_ID): String =
        """{"id":"$eventId","type":"servers.channel_deleted.v1","occurred_at":"$TIME","payload":{"server_id":"$serverId","channel_id":"$channelId","access_version":3,"requested_at":"$TIME"}}"""

    private fun awaitAcknowledgement(
        timeout: Duration = DEFAULT_TIMEOUT
    ): ChannelStateDeletedEvent {
        val message = awaitMessage(ackQueue, timeout)
        val event = mapper.readValue(String(message.body, StandardCharsets.UTF_8), ACK_TYPE)
        await("acknowledgement publication commit", timeout) {
            ack(event.payload.channelId)?.status == "published"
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
        condition: () -> Boolean,
    ) {
        val deadline = System.nanoTime() + timeout.toNanos()
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(25)
        }
        assertTrue(condition(), "Timed out waiting for $description")
    }

    private fun queueDepth(queue: String): Long? =
        (admin.getQueueProperties(queue)?.get(RabbitAdmin.QUEUE_MESSAGE_COUNT) as? Number)?.toLong()

    private fun readCount(channelId: UUID): Int =
        assertNotNull(
            jdbc.queryForObject(
                "SELECT count(*) FROM channel_reads WHERE channel_id = ?",
                Int::class.java,
                channelId,
            )
        )

    private fun activity(channelId: UUID): Activity? =
        jdbc
            .query(
                """
                SELECT server_id, latest_message_sequence, latest_message_at,
                       is_deleted, deletion_event_id
                FROM channel_activity WHERE channel_id = ?
                """
                    .trimIndent(),
                { row, _ ->
                    Activity(
                        row.getObject("server_id", UUID::class.java),
                        row.getLong("latest_message_sequence"),
                        row.getObject("latest_message_at", OffsetDateTime::class.java)?.toInstant(),
                        row.getBoolean("is_deleted"),
                        row.getObject("deletion_event_id", UUID::class.java),
                    )
                },
                channelId,
            )
            .singleOrNull()

    private fun ack(channelId: UUID): Ack? =
        jdbc
            .query(
                """
                SELECT event_id, publication_status, received_at, published_at
                FROM channel_deletion_acks WHERE channel_id = ?
                """
                    .trimIndent(),
                { row, _ ->
                    Ack(
                        row.getObject("event_id", UUID::class.java),
                        row.getString("publication_status"),
                        row.getObject("received_at", OffsetDateTime::class.java).toInstant(),
                        row.getObject("published_at", OffsetDateTime::class.java)?.toInstant(),
                    )
                },
                channelId,
            )
            .singleOrNull()

    private fun seedActivity(channelId: UUID) {
        jdbc.update(
            """
            INSERT INTO channel_activity(channel_id, server_id, latest_message_sequence, latest_message_at)
            VALUES (?, ?, 7, ?)
            """
                .trimIndent(),
            channelId,
            SERVER_ID,
            TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun seedReads(channelId: UUID, count: Int): List<Pair<UUID, UUID>> {
        val identities = (1..count).map { UUID.randomUUID() to UUID.randomUUID() }
        identities.forEach { (membershipId, userId) ->
            jdbc.update(
                """
                INSERT INTO membership_read_scopes(
                    membership_id, server_id, user_id, access_version, changed_at
                ) VALUES (?, ?, ?, 3, ?)
                """
                    .trimIndent(),
                membershipId,
                SERVER_ID,
                userId,
                TIME.atOffset(ZoneOffset.UTC),
            )
            jdbc.update(
                """
                INSERT INTO channel_reads(membership_id, channel_id, server_id, read_sequence, read_at)
                VALUES (?, ?, ?, 7, ?)
                """
                    .trimIndent(),
                membershipId,
                channelId,
                SERVER_ID,
                TIME.atOffset(ZoneOffset.UTC),
            )
        }
        return identities
    }

    private fun lockRead(connection: Connection, channelId: UUID) {
        connection.autoCommit = false
        connection
            .prepareStatement(
                "SELECT membership_id FROM channel_reads WHERE channel_id = ? FOR UPDATE"
            )
            .use { statement ->
                statement.setObject(1, channelId, Types.OTHER)
                statement.executeQuery().use { rows -> assertTrue(rows.next()) }
            }
    }

    private data class Activity(
        val serverId: UUID,
        val sequence: Long,
        val latestMessageAt: Instant?,
        val deleted: Boolean,
        val deletionEventId: UUID?,
    )

    private data class Ack(
        val eventId: UUID,
        val status: String,
        val completedAt: Instant,
        val publishedAt: Instant?,
    )

    companion object {
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val TIME = Instant.parse("2025-01-02T03:04:05Z")
        private val DEFAULT_TIMEOUT = Duration.ofSeconds(10)
        private val LONG_TIMEOUT = Duration.ofSeconds(30)
        private val ACK_TYPE =
            object : TypeReference<EventEnvelope<ChannelStateDeletedPayload>>() {}
        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_deletion_workflow_test")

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
