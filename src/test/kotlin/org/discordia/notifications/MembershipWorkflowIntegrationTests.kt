package org.discordia.notifications

import java.nio.charset.StandardCharsets
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.application.MembershipStore
import org.discordia.notifications.application.MembershipUpdateOutcome
import org.discordia.notifications.config.MembershipTopology
import org.discordia.notifications.persistence.PostgresMembershipStore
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
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.transaction.support.TransactionSynchronization
import org.springframework.transaction.support.TransactionSynchronizationManager
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName

@SpringBootTest
@Import(MembershipWorkflowIntegrationTests.FaultInjectionConfiguration::class)
@Testcontainers(disabledWithoutDocker = true)
class MembershipWorkflowIntegrationTests {

    @Autowired private lateinit var rabbitAdmin: RabbitAdmin
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var rabbitTemplate: RabbitTemplate
    @Autowired private lateinit var listenerRegistry: RabbitListenerEndpointRegistry
    @Autowired private lateinit var faultControl: PersistenceFaultControl

    @BeforeEach
    fun resetState() {
        stopListener()
        rabbitAdmin.purgeQueue(MembershipTopology.QUEUE, false)
        rabbitAdmin.purgeQueue(MembershipTopology.DEAD_LETTER_QUEUE, false)
        jdbc.update("DELETE FROM channel_reads")
        jdbc.update("DELETE FROM membership_read_scopes")
        jdbc.update("DELETE FROM channel_activity")
        faultControl.reset()
        startListener()
    }

    @Test
    fun processesValidDuplicateReorderedDepartureAndRejoinEvents() {
        publish(event(MEMBERSHIP_ID, present = true, version = 2, changedAt = TIME_2))
        awaitSuccessfulCompletions(1)

        publish(event(MEMBERSHIP_ID, present = true, version = 2, changedAt = TIME_2))
        publish(event(MEMBERSHIP_ID, present = true, version = 1, changedAt = TIME_1))
        awaitSuccessfulCompletions(3)

        publish(event(MEMBERSHIP_ID, present = false, version = 3, changedAt = TIME_3))
        awaitSuccessfulCompletions(4)

        publish(event(REJOIN_MEMBERSHIP_ID, present = true, version = 4, changedAt = TIME_4))
        awaitSuccessfulCompletions(5)

        assertEquals(Scope(3, false), scope(MEMBERSHIP_ID))
        assertEquals(Scope(4, true), scope(REJOIN_MEMBERSHIP_ID))
        assertEquals(1, activeScopeCount())
        assertNull(rabbitTemplate.receive(MembershipTopology.DEAD_LETTER_QUEUE))
    }

    @Test
    fun malformedAndConflictingMessagesReachMembershipDeadLetterQueue() {
        val malformed = "not-json"
        publish(malformed)
        assertContentEquals(malformed.toByteArray(StandardCharsets.UTF_8), awaitDeadLetter().body)
        assertEquals(0, faultControl.attempts.get())

        publish(event(MEMBERSHIP_ID, present = true, version = 5, changedAt = TIME_3))
        awaitSuccessfulCompletions(1)
        val conflicting = event(MEMBERSHIP_ID, present = false, version = 5, changedAt = TIME_4)
        publish(conflicting)

        assertContentEquals(conflicting.toByteArray(StandardCharsets.UTF_8), awaitDeadLetter().body)
        assertEquals(Scope(5, true), scope(MEMBERSHIP_ID))
    }

    @Test
    fun exactSubMicrosecondRedeliveryIsUnchangedAndNotDeadLettered() {
        val changedAt = Instant.parse("2025-01-02T03:04:05.123456789Z")
        val original = event(MEMBERSHIP_ID, present = true, version = 6, changedAt = changedAt)

        publish(original)
        awaitSuccessfulCompletions(1)
        val rowVersion = scopeRowVersion(MEMBERSHIP_ID)

        publish(original)
        awaitSuccessfulCompletions(2)

        assertEquals(rowVersion, scopeRowVersion(MEMBERSHIP_ID))
        assertNull(rabbitTemplate.receive(MembershipTopology.DEAD_LETTER_QUEUE))
    }

    @Test
    @org.junit.jupiter.api.Timeout(30)
    fun transientFailureGetsOnlyThreeBoundedRetriesBeforeDeadLettering() {
        faultControl.failNext(Int.MAX_VALUE)
        val original = event(MEMBERSHIP_ID, present = true, version = 1, changedAt = TIME_1)

        publish(original)

        val deadLetter = awaitDeadLetter(RETRY_TIMEOUT)
        assertContentEquals(original.toByteArray(StandardCharsets.UTF_8), deadLetter.body)
        assertEquals(4, faultControl.attempts.get(), "initial delivery plus three retries")
        assertEquals(0, scopeCount())
    }

    private fun publish(json: String) {
        val properties = MessageProperties()
        properties.contentType = MessageProperties.CONTENT_TYPE_JSON
        rabbitTemplate.send(
            MembershipTopology.EVENTS_EXCHANGE,
            MembershipTopology.ROUTING_KEY,
            Message(json.toByteArray(StandardCharsets.UTF_8), properties),
        )
    }

    private fun listenerContainer(): SimpleMessageListenerContainer =
        listenerRegistry.getListenerContainer(MembershipTopology.LISTENER_ID)
            as? SimpleMessageListenerContainer
            ?: error("Membership listener container is not registered")

    private fun stopListener() {
        val listener = listenerContainer()
        listener.stop()
        await("membership listener to stop") {
            !listener.isRunning && listener.activeConsumerCount == 0
        }
    }

    private fun startListener() {
        val listener = listenerContainer()
        listener.start()
        await("membership listener to have an active consumer") {
            listener.isRunning && listener.isActive && listener.activeConsumerCount > 0
        }
    }

    private fun awaitSuccessfulCompletions(expected: Int, timeout: Duration = DEFAULT_TIMEOUT) {
        await("successful membership completions", timeout) {
            faultControl.successfulCompletions.get() == expected
        }
    }

    private fun awaitDeadLetter(timeout: Duration = DEFAULT_TIMEOUT): Message {
        val received = AtomicReference<Message?>()
        await("dead-lettered membership delivery", timeout) {
            val message = rabbitTemplate.receive(MembershipTopology.DEAD_LETTER_QUEUE)
            if (message != null) received.set(message)
            message != null
        }
        return assertNotNull(received.get())
    }

    private fun scope(membershipId: UUID): Scope? =
        jdbc
            .query(
                "SELECT access_version, is_active FROM membership_read_scopes WHERE membership_id = ?",
                { row, _ -> Scope(row.getLong(1), row.getBoolean(2)) },
                membershipId,
            )
            .singleOrNull()

    private fun scopeRowVersion(membershipId: UUID): String =
        assertNotNull(
            jdbc.queryForObject(
                "SELECT xmin::text FROM membership_read_scopes WHERE membership_id = ?",
                String::class.java,
                membershipId,
            )
        )

    private fun activeScopeCount(): Int =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT count(*) FROM membership_read_scopes WHERE server_id = ? AND user_id = ? AND is_active",
                Int::class.java,
                SERVER_ID,
                USER_ID,
            )
        )

    private fun scopeCount(): Int =
        assertNotNull(
            jdbc.queryForObject("SELECT count(*) FROM membership_read_scopes", Int::class.java)
        )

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

    class PersistenceFaultControl {
        val attempts = AtomicInteger()
        val successfulCompletions = AtomicInteger()
        private val failuresRemaining = AtomicInteger()

        fun reset() {
            attempts.set(0)
            successfulCompletions.set(0)
            failuresRemaining.set(0)
        }

        fun failNext(count: Int) {
            failuresRemaining.set(count)
        }

        fun beforeWrite() {
            attempts.incrementAndGet()
            failuresRemaining
                .getAndUpdate { remaining ->
                    if (remaining == Int.MAX_VALUE) Int.MAX_VALUE
                    else (remaining - 1).coerceAtLeast(0)
                }
                .takeIf { it > 0 }
                ?.let { throw TransientDataAccessResourceException("injected transient failure") }
        }

        fun completed() {
            successfulCompletions.incrementAndGet()
        }
    }

    class FaultInjectingStore(
        private val control: PersistenceFaultControl,
        private val delegate: PostgresMembershipStore,
    ) : MembershipStore {
        override fun apply(
            serverId: UUID,
            userId: UUID,
            membershipId: UUID,
            present: Boolean,
            accessVersion: Long,
            changedAt: Instant,
        ): MembershipUpdateOutcome {
            control.beforeWrite()
            check(TransactionSynchronizationManager.isSynchronizationActive()) {
                "Membership store must run inside an active transaction synchronization"
            }
            val outcome =
                delegate.apply(serverId, userId, membershipId, present, accessVersion, changedAt)
            TransactionSynchronizationManager.registerSynchronization(
                object : TransactionSynchronization {
                    override fun afterCommit() {
                        control.completed()
                    }
                }
            )
            return outcome
        }
    }

    @TestConfiguration(proxyBeanMethods = false)
    class FaultInjectionConfiguration {
        @Bean fun membershipPersistenceFaultControl() = PersistenceFaultControl()

        @Bean
        @Primary
        fun faultInjectingMembershipStore(
            control: PersistenceFaultControl,
            jdbc: NamedParameterJdbcTemplate,
        ): MembershipStore = FaultInjectingStore(control, PostgresMembershipStore(jdbc))
    }

    companion object {
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val REJOIN_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val ACTOR_ID = UUID.fromString("00000000-0000-0000-0000-000000000005")
        private val TIME_1 = Instant.parse("2025-01-02T03:04:01Z")
        private val TIME_2 = Instant.parse("2025-01-02T03:04:02Z")
        private val TIME_3 = Instant.parse("2025-01-02T03:04:03Z")
        private val TIME_4 = Instant.parse("2025-01-02T03:04:04Z")
        private val DEFAULT_TIMEOUT = Duration.ofSeconds(5)
        private val RETRY_TIMEOUT = Duration.ofSeconds(12)

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_membership_workflow_test")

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
