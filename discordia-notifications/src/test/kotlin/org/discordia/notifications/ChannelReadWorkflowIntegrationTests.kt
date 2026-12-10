package org.discordia.notifications

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.URI
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelActivityStore
import org.discordia.notifications.application.ChannelReadAdvanceOutcome
import org.discordia.notifications.application.ChannelReadAdvanceResult
import org.discordia.notifications.application.MarkChannelReadCommand
import org.discordia.notifications.application.MarkChannelReadHandler
import org.discordia.notifications.application.MembershipStore
import org.discordia.notifications.controller.MarkChannelReadController
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.context.annotation.Import
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName

@SpringBootTest(
    properties =
        [
            "RABBITMQ_HOST=localhost",
            "RABBITMQ_PORT=5672",
            "RABBITMQ_USER=notifications",
            "RABBITMQ_PASSWORD=not-used",
            "SMTP_HOST=localhost",
            "SMTP_PORT=3025",
            "spring.rabbitmq.listener.simple.auto-startup=false",
            "spring.jpa.hibernate.ddl-auto=validate",
        ]
)
@AutoConfigureMockMvc
@Import(DisabledRabbitListenersTestConfiguration::class)
@Testcontainers(disabledWithoutDocker = true)
class ChannelReadWorkflowIntegrationTests {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private lateinit var mappings:
        org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var activity: ChannelActivityStore
    @Autowired private lateinit var memberships: MembershipStore
    @Autowired private lateinit var readHandler: MarkChannelReadHandler
    @Autowired private lateinit var transactionManager: PlatformTransactionManager

    @BeforeEach
    fun resetState() {
        upstream.reset()
        jdbc.update("DELETE FROM channel_reads")
        jdbc.update("DELETE FROM channel_activity")
        jdbc.update("DELETE FROM membership_read_scopes")
        seedMembership(MEMBERSHIP_ID, 7)
        TransactionTemplate(transactionManager).executeWithoutResult {
            activity.record(SERVER_ID, CHANNEL_ID, 42, MESSAGE_TIME)
        }
    }

    @Test
    fun readGateWithoutUnreadGateDoesNotRegisterGlobalReadAll() {
        val paths = mappings.handlerMethods.keys.flatMap { it.patternValues }
        assertTrue("/api/v1/notifications/read-all" !in paths)
    }

    @Test
    fun authorizedSuccessAndLostResponseRetryAreIdempotent() {
        performMarkRead().andExpect(status().isOk)
        val originalVersion = readVersion()

        performMarkRead().andExpect(status().isOk)

        assertEquals(42, readSequence())
        assertEquals(originalVersion, readVersion())
    }

    @Test
    fun serverWideVersionAdvanceStillReturnsOkAndRetryIsIdempotent() {
        upstream.accessVersion.set(8)

        performMarkRead().andExpect(status().isOk)
        val originalVersion = readVersion()

        upstream.accessVersion.set(9)
        performMarkRead().andExpect(status().isOk)

        assertEquals(42, readSequence())
        assertEquals(originalVersion, readVersion())
        assertEquals(MEMBERSHIP_ID, persistedMembershipId())
    }

    @Test
    @Timeout(15)
    fun activityArrivingAfterConfirmedCutoffRemainsUnread() {
        val start = CountDownLatch(1)
        Executors.newFixedThreadPool(2).use { executor ->
            val read =
                executor.submit<ChannelReadAdvanceResult> {
                    assertTrue(start.await(5, TimeUnit.SECONDS), "concurrent read did not start")
                    readHandler.markRead(
                        MarkChannelReadCommand(USER_ID, SERVER_ID, CHANNEL_ID, sequence = 42)
                    )
                }
            val message = executor.submit {
                assertTrue(start.await(5, TimeUnit.SECONDS), "concurrent activity did not start")
                TransactionTemplate(transactionManager).executeWithoutResult {
                    activity.record(SERVER_ID, CHANNEL_ID, 43, MESSAGE_TIME)
                }
            }
            start.countDown()
            val result = read.get(10, TimeUnit.SECONDS)
            message.get(10, TimeUnit.SECONDS)

            assertEquals(ChannelReadAdvanceOutcome.ADVANCED, result.outcome)
            assertEquals(42, result.effectiveReadSequence)
        }

        assertEquals(42, readSequence())
        assertEquals(43, activitySequence())
        assertTrue(activitySequence() > readSequence())
    }

    @Test
    fun departureAndRejoinFenceTheOldProgress() {
        performMarkRead().andExpect(status().isOk)
        TransactionTemplate(transactionManager).executeWithoutResult {
            memberships.apply(SERVER_ID, USER_ID, MEMBERSHIP_ID, false, 8, DEPARTURE_TIME)
            memberships.apply(SERVER_ID, USER_ID, REJOIN_MEMBERSHIP_ID, true, 9, REJOIN_TIME)
        }

        performMarkRead().andExpect(status().isServiceUnavailable)
        assertEquals(0, readCount())

        upstream.membershipId.set(REJOIN_MEMBERSHIP_ID)
        upstream.accessVersion.set(9)
        performMarkRead().andExpect(status().isOk)
        assertEquals(REJOIN_MEMBERSHIP_ID, persistedMembershipId())
    }

    @Test
    fun denialAndFutureSequenceCauseZeroMutation() {
        upstream.accessMode.set(AccessMode.DENIED)
        performMarkRead().andExpect(status().isNotFound)
        assertNoReadMutation()

        upstream.accessMode.set(AccessMode.ALLOWED)
        upstream.sequenceMode.set(SequenceMode.REJECTED)
        performMarkRead().andExpect(status().isConflict)
        assertNoReadMutation()
    }

    @Test
    @Timeout(10)
    fun timeoutAndMalformedSuccessAreUnavailableWithZeroMutation() {
        upstream.sequenceMode.set(SequenceMode.TIMEOUT)
        performMarkRead().andExpect(status().isServiceUnavailable)
        assertNoReadMutation()

        upstream.sequenceMode.set(SequenceMode.MALFORMED)
        performMarkRead().andExpect(status().isServiceUnavailable)
        assertNoReadMutation()
    }

    @Test
    fun missingActivityIsProjectionLagWithoutPlaceholderOrRead() {
        jdbc.update("DELETE FROM channel_activity")

        performMarkRead().andExpect(status().isServiceUnavailable)

        assertEquals(0, readCount())
        assertEquals(0, activityCount())
    }

    private fun performMarkRead() =
        mockMvc.perform(
            put("/api/v1/notifications/servers/$SERVER_ID/channels/$CHANNEL_ID/read-progress")
                .header(MarkChannelReadController.TRUSTED_USER_ID_HEADER, USER_ID)
                .contentType("application/json")
                .content("""{"sequence":"42"}""")
        )

    private fun seedMembership(membershipId: UUID, version: Long) {
        jdbc.update(
            "INSERT INTO membership_read_scopes(" +
                "membership_id, server_id, user_id, access_version, changed_at" +
                ") VALUES (?, ?, ?, ?, ?)",
            membershipId,
            SERVER_ID,
            USER_ID,
            version,
            MEMBERSHIP_TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun assertNoReadMutation() {
        assertEquals(0, readCount())
        assertEquals(1, activityCount())
        assertEquals(42, activitySequence())
    }

    private fun readCount() =
        checkNotNull(jdbc.queryForObject("SELECT count(*) FROM channel_reads", Int::class.java))

    private fun activityCount() =
        checkNotNull(jdbc.queryForObject("SELECT count(*) FROM channel_activity", Int::class.java))

    private fun readSequence() =
        checkNotNull(
            jdbc.queryForObject("SELECT read_sequence FROM channel_reads", Long::class.java)
        )

    private fun activitySequence() =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT latest_message_sequence FROM channel_activity WHERE channel_id = ?",
                Long::class.java,
                CHANNEL_ID,
            )
        )

    private fun readVersion() =
        checkNotNull(
            jdbc.queryForObject("SELECT xmin::text FROM channel_reads", String::class.java)
        )

    private fun persistedMembershipId() =
        checkNotNull(
            jdbc.queryForObject("SELECT membership_id FROM channel_reads", UUID::class.java)
        )

    companion object {
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val REJOIN_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000013")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val MEMBERSHIP_TIME = Instant.parse("2025-01-02T03:00:00Z")
        private val MESSAGE_TIME = Instant.parse("2025-01-02T03:04:00Z")
        private val DEPARTURE_TIME = Instant.parse("2025-01-02T03:08:00Z")
        private val REJOIN_TIME = Instant.parse("2025-01-02T03:09:00Z")
        private val upstream = ChannelReadStubProviders()

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_channel_read_workflow_test")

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
            registry.add("discordia.channel-read.enabled") { true }
            registry.add("discordia.channel-read.servers-base-url") { upstream.baseUrl.toString() }
            registry.add("discordia.channel-read.communications-base-url") {
                upstream.baseUrl.toString()
            }
            registry.add("discordia.channel-read.servers-access-path") { ACCESS_PATH }
            registry.add("discordia.channel-read.communications-sequence-path") { SEQUENCE_PATH }
            // Positive HTTP and concurrent cases need headroom under the complete suite's load.
            registry.add("discordia.channel-read.connect-timeout") { "${HTTP_TIMEOUT_MS}ms" }
            registry.add("discordia.channel-read.response-timeout") { "${HTTP_TIMEOUT_MS}ms" }
            registry.add("discordia.channel-read.service-auth-header") { SERVICE_AUTH_HEADER }
            registry.add("discordia.channel-read.service-credential") { SERVICE_CREDENTIAL }
            registry.add("discordia.channel-read.max-response-bytes") { 16 * 1024 }
        }

        @JvmStatic
        @AfterAll
        fun stopUpstream() {
            upstream.close()
        }
    }
}

private enum class AccessMode {
    ALLOWED,
    DENIED,
}

private enum class SequenceMode {
    COMMITTED,
    REJECTED,
    TIMEOUT,
    MALFORMED,
}

private class ChannelReadStubProviders : AutoCloseable {
    val accessMode = AtomicReference(AccessMode.ALLOWED)
    val sequenceMode = AtomicReference(SequenceMode.COMMITTED)
    val membershipId = AtomicReference(INITIAL_MEMBERSHIP_ID)
    val accessVersion = AtomicReference(INITIAL_ACCESS_VERSION)
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val executor = Executors.newVirtualThreadPerTaskExecutor()
    val baseUrl: URI

    init {
        reset()
        server.executor = executor
        server.createContext(ACCESS_PATH) { exchange ->
            if (!hasExpectedCredential(exchange)) {
                send(exchange, 401, "{}")
                return@createContext
            }
            when (accessMode.get()) {
                AccessMode.DENIED -> send(exchange, 403, """{"allowed":false}""")
                AccessMode.ALLOWED ->
                    send(
                        exchange,
                        200,
                        """{"allowed":true,"server_id":"00000000-0000-0000-0000-000000000002","membership_id":"${membershipId.get()}","access_version":${accessVersion.get()},"text_channel":true}""",
                    )
            }
        }
        server.createContext(SEQUENCE_PATH) { exchange ->
            if (!hasExpectedCredential(exchange)) {
                send(exchange, 401, "{}")
                return@createContext
            }
            when (sequenceMode.get()) {
                SequenceMode.REJECTED -> send(exchange, 409, """{"committed":false}""")
                SequenceMode.MALFORMED ->
                    send(exchange, 200, """{"committed":true,"sequence":42}""")
                SequenceMode.TIMEOUT -> {
                    Thread.sleep(HTTP_TIMEOUT_MS + 1_000)
                    runCatching { send(exchange, 200, "{}") }
                }
                SequenceMode.COMMITTED ->
                    send(
                        exchange,
                        200,
                        """{"server_id":"00000000-0000-0000-0000-000000000002","channel_id":"00000000-0000-0000-0000-000000000004","sequence":"42","committed":true}""",
                    )
            }
        }
        server.start()
        baseUrl = URI.create("http://127.0.0.1:${server.address.port}")
    }

    fun reset() {
        accessMode.set(AccessMode.ALLOWED)
        sequenceMode.set(SequenceMode.COMMITTED)
        membershipId.set(INITIAL_MEMBERSHIP_ID)
        accessVersion.set(INITIAL_ACCESS_VERSION)
    }

    private fun hasExpectedCredential(exchange: HttpExchange): Boolean =
        exchange.requestHeaders.getFirst(SERVICE_AUTH_HEADER) == SERVICE_CREDENTIAL

    private fun send(exchange: HttpExchange, status: Int, body: String) {
        exchange.requestBody.use { it.readAllBytes() }
        val bytes = body.toByteArray()
        exchange.responseHeaders.set("Content-Type", "application/json")
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    override fun close() {
        server.stop(0)
        executor.shutdown()
        if (!executor.awaitTermination(2, TimeUnit.SECONDS)) {
            executor.shutdownNow()
            check(executor.awaitTermination(2, TimeUnit.SECONDS)) {
                "Channel-read stub executor did not terminate"
            }
        }
    }

    private companion object {
        private val INITIAL_MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private const val INITIAL_ACCESS_VERSION = 7L
    }
}

private const val ACCESS_PATH = "/channel-access"
private const val HTTP_TIMEOUT_MS = 2_000L
private const val SEQUENCE_PATH = "/committed-sequence"
private const val SERVICE_AUTH_HEADER = "X-Test-Service-Authorization"
private const val SERVICE_CREDENTIAL = "fixture-credential"
