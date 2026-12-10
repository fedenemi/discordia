package org.discordia.notifications

import com.rabbitmq.client.AMQP
import com.rabbitmq.client.ConnectionFactory
import java.time.Duration
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelActivityHandler
import org.discordia.notifications.application.UnreadPublishResult
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.contract.ChannelDeletedPayload
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.MembershipChangedPayload
import org.discordia.notifications.contract.MessageCreatedPayload
import org.discordia.notifications.contract.UnreadEventCodec
import org.discordia.notifications.messaging.RabbitUnreadPublicationPublisher
import org.discordia.notifications.persistence.PostgresUnreadPublicationStore
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.amqp.rabbit.connection.CachingConnectionFactory
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.boot.WebApplicationType
import org.springframework.boot.builder.SpringApplicationBuilder
import org.springframework.context.ConfigurableApplicationContext
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName
import tools.jackson.databind.json.JsonMapper

/**
 * Actual RabbitMQ 4 fan-out/confirms and PostgreSQL 17 durability across Spring process lifetimes.
 */
@Timeout(60)
class UnreadPublicationRestartIntegrationTests {
    private val store
        get() = PostgresUnreadPublicationStore(database.namedJdbc)

    private val mapper =
        JsonMapper.builder()
            .findAndAddModules()
            .also { JacksonConfiguration().strictJsonMapperCustomizer().customize(it) }
            .build()
    private val codec = UnreadEventCodec(mapper)

    @BeforeEach fun reset() = database.clear()

    @Test
    fun commitWithGateOffSurvivesRestartAndBothProcessesReceiveIdenticalChangesAndCheckpoints() {
        ProcessQueue().use { firstQueue ->
            ProcessQueue().use { secondQueue ->
                startContext(false).use { first ->
                    first.getBean(ChannelActivityHandler::class.java).handle(activityEvent())
                }
                val pending = store.findPending(10).single()
                assertEquals(1L, database.pendingCount())
                assertEquals(null, firstQueue.channel.basicGet(firstQueue.name, true))
                startContext(true).use {
                    val a = codec.decodeChanged(firstQueue.receive(CHANGED))
                    val b = codec.decodeChanged(secondQueue.receive(CHANGED))
                    assertEquals(a, b)
                    assertEquals(pending.publicationId, a.id)
                    assertEquals(pending.scopeEpoch, a.payload.scopeEpoch)
                    assertEquals(pending.scopeRevision, a.payload.scopeRevision)
                    awaitUnread("durable broker confirmation") { database.pendingCount() == 0L }
                    val checkpoint = codec.decodeCheckpoint(firstQueue.receive(CHECKPOINT))
                    val copy = codec.decodeCheckpoint(secondQueue.receive(CHECKPOINT))
                    assertEquals(checkpoint, copy)
                    assertTrue(checkpoint.payload.caughtUp)
                    assertEquals(0L, checkpoint.payload.oldestPendingMs)
                }
            }
        }
    }

    @Test
    fun confirmBeforeSavingSuccessReplaysTheSameIdAndRevisionAfterRestart() {
        ProcessQueue().use { queue ->
            val pending =
                startContext(false).use { first ->
                    first.getBean(ChannelActivityHandler::class.java).handle(activityEvent())
                    val work = store.findPending(10).single()
                    // Stop at the real broker/database boundary: accepted by RabbitMQ, no success
                    // write.
                    adapter().use {
                        assertEquals(
                            UnreadPublishResult.CONFIRMED,
                            it.publisher.publishChanged(work),
                        )
                    }
                    work
                }
            val beforeRestart = codec.decodeChanged(queue.receive(CHANGED))
            assertEquals(1L, database.pendingCount())
            startContext(true).use {
                val replay = codec.decodeChanged(queue.receive(CHANGED))
                assertEquals(beforeRestart, replay)
                assertEquals(pending.publicationId, replay.id)
                awaitUnread("replayed revision confirmed durably") { database.pendingCount() == 0L }
            }
        }
    }

    @Test
    fun publisherEpochChangesAcrossRuntimeRestartAndSequenceRestartsAtOne() {
        ProcessQueue().use { queue ->
            val first = startContext(true).use { codec.decodeCheckpoint(queue.receive(CHECKPOINT)) }
            // Drain any later checkpoint from the closing owner before observing the next process.
            while (queue.channel.basicGet(queue.name, true) != null) {}
            startContext(true).use {
                val restarted = codec.decodeCheckpoint(queue.receive(CHECKPOINT))
                assertNotEquals(first.payload.publisherEpoch, restarted.payload.publisherEpoch)
                assertEquals(1L, restarted.payload.heartbeatSeq)
            }
        }
    }

    @Test
    fun realMandatoryNoRouteIsAnExplicitAllowedOutcome() {
        val work = database.transaction { store.record(activityScope()) }
        rawConnection().use { connection ->
            connection.createChannel().use { channel ->
                // Each test reuses this broker, so clear bindings left by any earlier test.
                channel.exchangeDeclare(EXCHANGE, "topic", true)
                channel.exchangeDelete(EXCHANGE)
                channel.exchangeDeclare(EXCHANGE, "topic", true)
            }
        }
        adapter().use {
            assertEquals(UnreadPublishResult.NO_ROUTE, it.publisher.publishChanged(work))
        }
    }

    @Test
    fun fullRejectPublishQueueNacksWithoutDiscardingItsOldestMessageAndCanRetry() {
        ProcessQueue().use { queue ->
            ProcessQueue().use { healthy ->
                val sentinel = "synthetic-queue-filler".toByteArray()
                queue.channel.confirmSelect()
                repeat(4096) {
                    queue.channel.basicPublish(
                        "",
                        queue.name,
                        AMQP.BasicProperties.Builder().deliveryMode(2).build(),
                        sentinel,
                    )
                }
                queue.channel.waitForConfirmsOrDie(5000)
                val work = database.transaction { store.record(activityScope()) }
                adapter().use { transport ->
                    assertEquals(
                        UnreadPublishResult.RETRYABLE_FAILURE,
                        transport.publisher.publishChanged(work),
                    )
                    assertEquals(4096, queue.channel.queueDeclarePassive(queue.name).messageCount)
                    assertEquals(
                        sentinel.toList(),
                        queue.channel.basicGet(queue.name, true).body.toList(),
                    )
                    assertEquals(
                        UnreadPublishResult.CONFIRMED,
                        transport.publisher.publishChanged(work),
                    )
                    assertEquals(4096, queue.channel.queueDeclarePassive(queue.name).messageCount)
                    val acceptedAtHealthyProcess = codec.decodeChanged(healthy.receive(CHANGED))
                    val retryAtHealthyProcess = codec.decodeChanged(healthy.receive(CHANGED))
                    assertEquals(acceptedAtHealthyProcess, retryAtHealthyProcess)
                    assertEquals(work.publicationId, retryAtHealthyProcess.id)
                }
            }
        }
    }

    @Test
    fun actualBrokerInterruptionLeavesDurableWorkAndRuntimeRecovers() {
        ProcessQueue().use { queue ->
            val work = database.transaction { store.record(activityScope()) }
            val stopped = rabbit.execInContainer("rabbitmqctl", "stop_app")
            assertEquals(0, stopped.exitCode)
            try {
                adapter().use {
                    assertEquals(
                        UnreadPublishResult.RETRYABLE_FAILURE,
                        it.publisher.publishChanged(work),
                    )
                }
                assertEquals(listOf(work), store.findPending(10))
            } finally {
                assertEquals(0, rabbit.execInContainer("rabbitmqctl", "start_app").exitCode)
            }
            // Exclusive queues disappear when their connections close. A process reconnects anew.
            ProcessQueue().use { reconnected ->
                startContext(true).use {
                    assertEquals(
                        work.publicationId,
                        codec.decodeChanged(reconnected.receive(CHANGED)).id,
                    )
                    awaitUnread("post-interruption confirmation") { database.pendingCount() == 0L }
                    assertTrue(
                        codec.decodeCheckpoint(reconnected.receive(CHECKPOINT)).payload.caughtUp
                    )
                }
            }
        }
    }

    @Test
    @Timeout(120)
    fun saturatedIncomingWritersSurviveNormalRetryExhaustionAndApplyAfterCapacityReturns() {
        startContext(false).use { context ->
            val rabbitTemplate = context.getBean(RabbitTemplate::class.java)
            val cases =
                listOf(
                    IntakeCase(
                        EventTypes.MESSAGE_CREATED,
                        activityEvent(),
                        "channel-activity",
                        "channel_activity",
                        "channel_activity",
                    ),
                    IntakeCase(
                        EventTypes.MEMBERSHIP_CHANGED,
                        EventEnvelope(
                            UUID.randomUUID(),
                            EventTypes.MEMBERSHIP_CHANGED,
                            TIME,
                            MembershipChangedPayload(SERVER, USER, MEMBERSHIP, true, 1, USER, TIME),
                        ),
                        "membership",
                        "membership_read_scopes",
                        "membership",
                    ),
                    IntakeCase(
                        EventTypes.CHANNEL_DELETED,
                        EventEnvelope(
                            UUID.randomUUID(),
                            EventTypes.CHANNEL_DELETED,
                            TIME,
                            ChannelDeletedPayload(SERVER, CHANNEL, 1, TIME),
                        ),
                        "channel-deletion",
                        "channel_activity",
                        "channel_fenced",
                    ),
                )
            cases.forEach { case ->
                database.clear()
                database.fillPending()
                val json = mapper.writeValueAsBytes(case.event)
                rabbitTemplate.send(
                    "discordia.events",
                    case.type,
                    org.springframework.amqp.core.Message(json),
                )
                // Normal retries take 1 + 2 + 4 seconds. Crossing that window must not poison
                // intake.
                val deadline = System.nanoTime() + Duration.ofSeconds(9).toNanos()
                rawConnection().use { connection ->
                    connection.createChannel().use { channel ->
                        while (System.nanoTime() < deadline) {
                            assertEquals(
                                0L,
                                database.jdbc.queryForObject(
                                    "SELECT count(*) FROM ${case.table}",
                                    Long::class.java,
                                ),
                            )
                            assertEquals(
                                0,
                                channel
                                    .queueDeclarePassive(
                                        "discordia.notifications.${case.queue}.v1.dlq"
                                    )
                                    .messageCount,
                            )
                            Thread.sleep(100)
                        }
                    }
                }
                database.jdbc.execute("DELETE FROM unread_publication_outbox")
                awaitUnread(
                    "same retained ${case.type} delivery applied after capacity returns",
                    Duration.ofSeconds(15),
                ) {
                    database.jdbc.queryForObject(
                        "SELECT count(*) FROM ${case.table}",
                        Long::class.java,
                    ) == 1L
                }
                assertEquals(1L, database.pendingCount())
                assertEquals(case.change, store.findPending(10).single().scope.change)
            }
        }
    }

    private data class IntakeCase(
        val type: String,
        val event: Any,
        val queue: String,
        val table: String,
        val change: String,
    )

    private fun activityEvent() =
        EventEnvelope(
            UUID.randomUUID(),
            EventTypes.MESSAGE_CREATED,
            TIME,
            MessageCreatedPayload(SERVER, CHANNEL, UUID.randomUUID(), USER, 7, TIME),
        )

    private fun startContext(enabled: Boolean): ConfigurableApplicationContext =
        SpringApplicationBuilder(NotificationsApplication::class.java)
            .web(WebApplicationType.NONE)
            .properties(
                mapOf(
                    "DATABASE_HOST" to database.postgres.host,
                    "DATABASE_PORT" to database.postgres.firstMappedPort,
                    "DATABASE_NAME" to database.postgres.databaseName,
                    "DATABASE_USER" to database.postgres.username,
                    "DATABASE_PASSWORD" to database.postgres.password,
                    "RABBITMQ_HOST" to rabbit.host,
                    "RABBITMQ_PORT" to rabbit.amqpPort,
                    "RABBITMQ_USER" to "guest",
                    "RABBITMQ_PASSWORD" to "guest",
                    "SMTP_HOST" to "localhost",
                    "SMTP_PORT" to 3025,
                    "UNREAD_LIVE_ENABLED" to enabled,
                )
            )
            .run()

    private fun rawConnection() =
        ConnectionFactory()
            .also {
                it.host = rabbit.host
                it.port = rabbit.amqpPort
                it.username = "guest"
                it.password = "guest"
                it.connectionTimeout = 2000
            }
            .newConnection()

    private inner class ProcessQueue : AutoCloseable {
        val connection = rawConnection()
        val channel = connection.createChannel()
        val name = "discordia.communications.unread.v1.${UUID.randomUUID()}"

        init {
            channel.exchangeDeclare(EXCHANGE, "topic", true)
            channel.queueDeclare(
                name,
                false,
                true,
                true,
                mapOf("x-max-length" to 4096, "x-overflow" to "reject-publish"),
            )
            channel.queueBind(name, EXCHANGE, CHANGED)
            channel.queueBind(name, EXCHANGE, CHECKPOINT)
        }

        fun receive(type: String): ByteArray {
            var body: ByteArray? = null
            awaitUnread("$type on process queue") {
                val delivery = channel.basicGet(name, true)
                if (
                    delivery != null && mapper.readTree(delivery.body)["type"].stringValue() == type
                ) {
                    assertEquals(2, delivery.props.deliveryMode)
                    body = delivery.body
                }
                body != null
            }
            return checkNotNull(body)
        }

        override fun close() {
            if (channel.isOpen) channel.close()
            if (connection.isOpen) connection.close()
        }
    }

    private fun adapter() = AdapterResources()

    private inner class AdapterResources : AutoCloseable {
        val connectionFactory =
            CachingConnectionFactory(rabbit.host, rabbit.amqpPort).also {
                it.username = "guest"
                it.setPassword("guest")
                it.setConnectionTimeout(2000)
                it.setPublisherConfirmType(CachingConnectionFactory.ConfirmType.CORRELATED)
                it.setPublisherReturns(true)
            }
        val publisher =
            RabbitUnreadPublicationPublisher(
                RabbitTemplate(connectionFactory).also { it.setMandatory(true) },
                codec,
            )

        override fun close() = connectionFactory.destroy()
    }

    companion object {
        private const val EXCHANGE = "discordia.notifications.unread"
        private const val CHANGED = "notifications.unread.changed.v1"
        private const val CHECKPOINT = "notifications.unread.checkpoint.v1"
        private val database = UnreadPublicationDatabase()
        private val rabbit = RabbitMQContainer(DockerImageName.parse("rabbitmq:4-management"))

        @BeforeAll
        @JvmStatic
        fun start() {
            database.start()
            rabbit.start()
        }

        @AfterAll
        @JvmStatic
        fun stop() {
            rabbit.stop()
            database.close()
        }
    }
}
