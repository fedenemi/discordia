package org.discordia.notifications

import java.nio.charset.StandardCharsets
import java.sql.Types
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelActivityStore
import org.discordia.notifications.application.ChannelActivityUpdateOutcome
import org.discordia.notifications.config.ChannelActivityTopology
import org.discordia.notifications.persistence.PostgresChannelActivityStore
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.rabbit.core.RabbitAdmin
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary
import org.springframework.dao.TransientDataAccessResourceException
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName

@SpringBootTest
@Import(ChannelActivityWorkflowIntegrationTests.FaultInjectionConfiguration::class)
@Testcontainers(disabledWithoutDocker = true)
class ChannelActivityWorkflowIntegrationTests {

    @Autowired private lateinit var rabbitAdmin: RabbitAdmin
    @Autowired private lateinit var rabbitTemplate: RabbitTemplate
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var namedJdbc: NamedParameterJdbcTemplate
    @Autowired private lateinit var listenerRegistry: RabbitListenerEndpointRegistry
    @Autowired private lateinit var faultControl: PersistenceFaultControl

    @BeforeEach
    fun resetState() {
        stopListener()
        rabbitAdmin.purgeQueue(ChannelActivityTopology.QUEUE, false)
        rabbitAdmin.purgeQueue(ChannelActivityTopology.DEAD_LETTER_QUEUE, false)
        // Include the deletion outbox and reads so an older tombstone cannot block fixture reset.
        jdbc.execute(
            "TRUNCATE notification_history, channel_mentions, channel_deletion_acks, channel_reads, channel_activity"
        )
        faultControl.reset()
        startListener()
    }

    @Test
    fun consumesCanonicalEventThroughListenerServiceAndPostgres() {
        publish(event(sequence = 7, createdAt = TIME_7))

        awaitSuccessfulCompletions(1)

        assertEquals(ActivityRow(SERVER_ID, 7, TIME_7, false), activityRow())
        assertNull(rabbitTemplate.receive(ChannelActivityTopology.DEAD_LETTER_QUEUE))
    }

    @Test
    fun newerDuplicateEqualAndOlderEventsKeepMaximumSequenceTimestamp() {
        val duplicate = event(sequence = 7, createdAt = TIME_7)
        publish(duplicate)
        await("initial activity") { activityRow()?.sequence == 7L }

        publish(event(sequence = 9, createdAt = TIME_9))
        publish(event(sequence = 9, createdAt = LATER_TIME))
        publish(event(sequence = 8, createdAt = LATER_TIME))
        publish(duplicate)
        awaitSuccessfulCompletions(5)

        assertEquals(ActivityRow(SERVER_ID, 9, TIME_9, false), activityRow())
    }

    @Test
    fun concurrentDeliveriesLeaveMaximumSequenceAndItsTimestamp() {
        Executors.newFixedThreadPool(8).use { executor ->
            executor
                .invokeAll(
                    (1L..20L).shuffled().map { sequence ->
                        java.util.concurrent.Callable {
                            publish(event(sequence = sequence, createdAt = timestamp(sequence)))
                        }
                    }
                )
                .forEach { it.get() }
        }

        awaitSuccessfulCompletions(20)
        assertEquals(ActivityRow(SERVER_ID, 20, timestamp(20), false), activityRow())
    }

    @Test
    fun delayedActivityCannotReviveDeletedState() {
        seedDeletedActivity()

        publish(event(sequence = 99, createdAt = LATER_TIME))
        awaitSuccessfulCompletions(1)

        assertEquals(ActivityRow(SERVER_ID, 7, TIME_7, true), activityRow())
    }

    @Test
    fun serverMismatchIsDeadLetteredWithoutAlteringRow() {
        publish(event(sequence = 7, createdAt = TIME_7))
        awaitSuccessfulCompletions(1)
        faultControl.reset()
        val conflicting = event(sequence = 9, createdAt = TIME_9, serverId = OTHER_SERVER_ID)

        publish(conflicting)

        val deadLetter = awaitDeadLetter()
        assertContentEquals(conflicting.toByteArray(StandardCharsets.UTF_8), deadLetter.body)
        assertEquals(1, faultControl.attempts.get())
        assertEquals(ActivityRow(SERVER_ID, 7, TIME_7, false), activityRow())
    }

    @Test
    fun malformedJsonGoesDirectlyToDeadLetterQueueWithoutDatabaseMutation() {
        val malformed = "{not-json"

        publish(malformed)

        val deadLetter = awaitDeadLetter()
        assertContentEquals(malformed.toByteArray(StandardCharsets.UTF_8), deadLetter.body)
        assertEquals(0, activityCount())
        assertEquals(0, faultControl.attempts.get())
    }

    @Test
    fun transientFailureCanRecoverBeforeRetryExhaustion() {
        faultControl.failNext(2)

        publish(event(sequence = 7, createdAt = TIME_7))

        awaitSuccessfulCompletions(1, RETRY_TIMEOUT)
        assertEquals(3, faultControl.attempts.get())
        assertNull(rabbitTemplate.receive(ChannelActivityTopology.DEAD_LETTER_QUEUE))
    }

    @Test
    fun transientFailureExhaustionDeadLettersOriginalAfterInitialAttemptAndThreeRetries() {
        faultControl.failNext(Int.MAX_VALUE)
        val original = event(sequence = 7, createdAt = TIME_7)

        publish(original)

        val deadLetter = awaitDeadLetter(RETRY_TIMEOUT)
        assertContentEquals(original.toByteArray(StandardCharsets.UTF_8), deadLetter.body)
        assertEquals(4, faultControl.attempts.get())
        assertEquals(0, activityCount())
    }

    @Test
    fun afterWriteFailureExhaustionRollsBackEveryAttemptBeforeDeadLettering() {
        faultControl.failAfterWrite(Int.MAX_VALUE)
        val original = event(sequence = 7, createdAt = TIME_7)

        publish(original)

        val deadLetter = awaitDeadLetter(RETRY_TIMEOUT)
        assertContentEquals(original.toByteArray(StandardCharsets.UTF_8), deadLetter.body)
        assertEquals(4, faultControl.attempts.get())
        assertEquals(0, faultControl.successfulCompletions.get())
        assertEquals(0, activityCount())
    }

    private fun publish(json: String) {
        val properties = MessageProperties()
        properties.contentType = MessageProperties.CONTENT_TYPE_JSON
        rabbitTemplate.send(
            ChannelActivityTopology.EVENTS_EXCHANGE,
            ChannelActivityTopology.ROUTING_KEY,
            Message(json.toByteArray(StandardCharsets.UTF_8), properties),
        )
    }

    private fun listenerContainer(): SimpleMessageListenerContainer =
        listenerRegistry.getListenerContainer(ChannelActivityTopology.LISTENER_ID)
            as? SimpleMessageListenerContainer
            ?: error("Channel activity listener container is not registered")

    private fun stopListener() {
        val listener = listenerContainer()
        listener.stop()
        await("channel activity listener to stop") {
            !listener.isRunning && listener.activeConsumerCount == 0
        }
    }

    private fun startListener() {
        val listener = listenerContainer()
        listener.start()
        await("channel activity listener to have an active consumer") {
            listener.isRunning && listener.isActive && listener.activeConsumerCount > 0
        }
    }

    private fun awaitSuccessfulCompletions(expected: Int, timeout: Duration = DEFAULT_TIMEOUT) {
        await("successful channel activity completions", timeout) {
            faultControl.successfulCompletions.get() == expected
        }
    }

    private fun awaitDeadLetter(timeout: Duration = DEFAULT_TIMEOUT): Message {
        val received = AtomicReference<Message?>()
        await("dead-lettered delivery", timeout) {
            val message = rabbitTemplate.receive(ChannelActivityTopology.DEAD_LETTER_QUEUE)
            if (message != null) received.set(message)
            message != null
        }
        return assertNotNull(received.get())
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

    private fun activityRow(): ActivityRow? =
        jdbc
            .query(
                """
                SELECT server_id, latest_message_sequence, latest_message_at, is_deleted
                FROM channel_activity
                WHERE channel_id = ?
                """
                    .trimIndent(),
                { result, _ ->
                    ActivityRow(
                        result.getObject("server_id", UUID::class.java),
                        result.getLong("latest_message_sequence"),
                        result
                            .getObject("latest_message_at", OffsetDateTime::class.java)
                            .toInstant(),
                        result.getBoolean("is_deleted"),
                    )
                },
                CHANNEL_ID,
            )
            .singleOrNull()

    private fun activityCount(): Int =
        assertNotNull(jdbc.queryForObject("SELECT count(*) FROM channel_activity", Int::class.java))

    private fun seedDeletedActivity() {
        val deletionEventId = UUID.fromString("00000000-0000-0000-0000-000000000099")
        namedJdbc.update(
            """
            INSERT INTO channel_activity(
                channel_id,
                server_id,
                latest_message_sequence,
                latest_message_at,
                is_deleted,
                deleted_at,
                deletion_event_id
            ) VALUES (:channelId, :serverId, 7, :latestMessageAt, true, :deletedAt, :deletionEventId)
            """
                .trimIndent(),
            MapSqlParameterSource()
                .addValue("channelId", CHANNEL_ID)
                .addValue("serverId", SERVER_ID)
                .addValue(
                    "latestMessageAt",
                    TIME_7.atOffset(ZoneOffset.UTC),
                    Types.TIMESTAMP_WITH_TIMEZONE,
                )
                .addValue(
                    "deletedAt",
                    Instant.parse("2025-01-03T00:00:00Z").atOffset(ZoneOffset.UTC),
                    Types.TIMESTAMP_WITH_TIMEZONE,
                )
                .addValue("deletionEventId", deletionEventId),
        )
        // This test exercises delayed activity after a completed deletion, not the cleanup worker.
        jdbc.update(
            """
            INSERT INTO channel_deletion_acks(
                event_id, channel_id, server_id, publication_status,
                received_at, published_at, updated_at
            ) VALUES (?, ?, ?, 'published', ?, ?, ?)
            """
                .trimIndent(),
            UUID.randomUUID(),
            CHANNEL_ID,
            SERVER_ID,
            LATER_TIME.atOffset(ZoneOffset.UTC),
            LATER_TIME.atOffset(ZoneOffset.UTC),
            LATER_TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun event(sequence: Long, createdAt: Instant, serverId: UUID = SERVER_ID): String =
        """
        {
          "id":"${UUID.randomUUID()}",
          "type":"communications.message_created.v1",
          "occurred_at":"$createdAt",
          "payload":{
            "server_id":"$serverId",
            "channel_id":"$CHANNEL_ID",
            "message_id":"${UUID.randomUUID()}",
            "author_id":"$AUTHOR_ID",
            "sequence":"$sequence",
            "created_at":"$createdAt"
          }
        }
        """
            .trimIndent()

    private fun timestamp(sequence: Long): Instant =
        Instant.parse("2025-01-02T03:04:${sequence.toString().padStart(2, '0')}Z")

    data class ActivityRow(
        val serverId: UUID,
        val sequence: Long,
        val latestMessageAt: Instant,
        val deleted: Boolean,
    )

    class PersistenceFaultControl {
        val attempts = AtomicInteger()
        val successfulCompletions = AtomicInteger()
        private val beforeWriteFailuresRemaining = AtomicInteger()
        private val afterWriteFailuresRemaining = AtomicInteger()

        fun reset() {
            attempts.set(0)
            successfulCompletions.set(0)
            beforeWriteFailuresRemaining.set(0)
            afterWriteFailuresRemaining.set(0)
        }

        fun failNext(count: Int) {
            beforeWriteFailuresRemaining.set(count)
        }

        fun failAfterWrite(count: Int) {
            afterWriteFailuresRemaining.set(count)
        }

        fun beforeWrite() {
            attempts.incrementAndGet()
            throwIfScheduled(beforeWriteFailuresRemaining)
        }

        fun afterWrite() {
            throwIfScheduled(afterWriteFailuresRemaining)
            successfulCompletions.incrementAndGet()
        }

        private fun throwIfScheduled(failuresRemaining: AtomicInteger) {
            failuresRemaining
                .getAndUpdate { remaining ->
                    if (remaining == Int.MAX_VALUE) Int.MAX_VALUE
                    else (remaining - 1).coerceAtLeast(0)
                }
                .takeIf { it > 0 }
                ?.let { throw TransientDataAccessResourceException("injected transient failure") }
        }
    }

    class FaultInjectingStore(
        private val control: PersistenceFaultControl,
        private val delegate: PostgresChannelActivityStore,
    ) : ChannelActivityStore {
        override fun record(
            serverId: UUID,
            channelId: UUID,
            sequence: Long,
            latestMessageAt: Instant,
        ): ChannelActivityUpdateOutcome {
            control.beforeWrite()
            val outcome = delegate.record(serverId, channelId, sequence, latestMessageAt)
            control.afterWrite()
            return outcome
        }
    }

    @TestConfiguration(proxyBeanMethods = false)
    class FaultInjectionConfiguration {
        @Bean fun persistenceFaultControl() = PersistenceFaultControl()

        @Bean
        @Primary
        fun faultInjectingChannelActivityStore(
            control: PersistenceFaultControl,
            jdbc: NamedParameterJdbcTemplate,
        ): ChannelActivityStore = FaultInjectingStore(control, PostgresChannelActivityStore(jdbc))
    }

    companion object {
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val OTHER_SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000011")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val AUTHOR_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val TIME_7 = Instant.parse("2025-01-02T03:04:07Z")
        private val TIME_9 = Instant.parse("2025-01-02T03:04:09Z")
        private val LATER_TIME = Instant.parse("2025-01-04T00:00:00Z")
        private val DEFAULT_TIMEOUT = Duration.ofSeconds(5)
        private val RETRY_TIMEOUT = Duration.ofSeconds(12)

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_workflow_test")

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
