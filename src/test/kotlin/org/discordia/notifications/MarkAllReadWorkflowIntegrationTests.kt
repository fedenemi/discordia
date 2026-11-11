package org.discordia.notifications

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.URI
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.context.annotation.Import
import org.springframework.http.MediaType
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.test.json.JsonCompareMode
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.content
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName
import tools.jackson.databind.json.JsonMapper

/**
 * Exercises the global read-all HTTP contract against projected PostgreSQL state and Servers pages.
 */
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
class MarkAllReadWorkflowIntegrationTests {
    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var transactionManager: PlatformTransactionManager

    @BeforeEach
    fun resetState() {
        upstream.reset()
        jdbc.execute(
            "TRUNCATE notification_history, channel_mentions, channel_deletion_acks, channel_reads, channel_activity"
        )
        jdbc.update("DELETE FROM membership_read_scopes")
    }

    @Test
    fun oneRequestClearsCapturedUnreadActivityInTwoMembershipScopes() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        seedScope(SERVER_TWO, MEMBERSHIP_TWO)
        val first = channel(101)
        val second = channel(102)
        val third = channel(201)
        seedActivity(SERVER_ONE, first, 4)
        seedActivity(SERVER_ONE, second, 8)
        seedActivity(SERVER_TWO, third, 12)
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, listOf(first, second))
        upstream.page(SERVER_TWO, null, MEMBERSHIP_TWO, listOf(third))

        markAll()
            .andExpect(status().isNoContent)
            .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
            .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"))
        assertEquals(4L, read(first)?.sequence)
        assertEquals(8L, read(second)?.sequence)
        assertEquals(12L, read(third)?.sequence)
        assertEquals(MEMBERSHIP_ONE, read(first)?.membershipId)
        assertEquals(MEMBERSHIP_TWO, read(third)?.membershipId)
        assertSnapshot(SERVER_ONE, emptyList())
        assertSnapshot(SERVER_TWO, emptyList())
        assertEquals(setOf(SERVER_ONE, SERVER_TWO), upstream.requests.map { it.serverId }.toSet())
    }

    @Test
    fun onlyLiveMatchingVisibleTextActivityAcrossAllPagesGetsProgress() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        val firstPage = (100L..199L).map(::channel)
        val secondPage =
            listOf(channel(200), channel(201), channel(301), channel(302), channel(303))
        firstPage.forEach { seedActivity(SERVER_ONE, it, 5) }
        secondPage.take(2).forEach { seedActivity(SERVER_ONE, it, 6) }
        seedActivity(SERVER_TWO, secondPage[2], 7)
        seedActivity(SERVER_ONE, secondPage[3], 7, deleted = true)
        val hidden = channel(400)
        val voice = channel(401)
        seedActivity(SERVER_ONE, hidden, 8)
        seedActivity(SERVER_ONE, voice, 8)
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, firstPage, nextCursor = "next")
        upstream.page(SERVER_ONE, "next", MEMBERSHIP_ONE, secondPage)

        markAll().andExpect(status().isNoContent)
        assertEquals(102, countReads())
        assertEquals(5L, read(firstPage.first())?.sequence)
        assertEquals(5L, read(firstPage.last())?.sequence)
        assertEquals(6L, read(secondPage[1])?.sequence)
        (secondPage.drop(2) + hidden + voice).forEach { assertEquals(null, read(it)) }
        assertEquals(2, upstream.requests.size)
        assertPageRequest(upstream.requests[0], SERVER_ONE, null)
        assertPageRequest(upstream.requests[1], SERVER_ONE, "next")
        assertSnapshot(SERVER_ONE, emptyList())
    }

    @Test
    @Timeout(15)
    fun firstBatchCutoffSurvivesLaterActivityAndEqualOrOlderRetries() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        seedScope(SERVER_TWO, MEMBERSHIP_TWO)
        val first = channel(110)
        val second = channel(210)
        val alreadyAhead = channel(111)
        seedActivity(SERVER_ONE, first, 5)
        seedActivity(SERVER_ONE, alreadyAhead, 2)
        seedRead(SERVER_ONE, MEMBERSHIP_ONE, alreadyAhead, 3)
        seedActivity(SERVER_TWO, second, 9)
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, listOf(first, alreadyAhead))
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        upstream.page(
            SERVER_TWO,
            null,
            MEMBERSHIP_TWO,
            listOf(second),
            entered = entered,
            release = release,
        )
        val aheadBefore = read(alreadyAhead)

        Executors.newSingleThreadExecutor().use { executor ->
            val request = executor.submit { markAll().andExpect(status().isNoContent) }
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS), "second server was not reached")
                assertEquals(
                    5L,
                    read(first)?.sequence,
                    "first server should commit before second lookup",
                )
                advanceActivity(first, 6)
            } finally {
                release.countDown()
            }
            request.get(10, TimeUnit.SECONDS)
        }

        assertEquals(5L, read(first)?.sequence)
        assertSnapshot(SERVER_ONE, listOf(first))
        val secondBefore = read(second)
        markAll().andExpect(status().isNoContent)
        assertEquals(6L, read(first)?.sequence)
        assertEquals(9L, read(second)?.sequence)
        assertEquals(
            secondBefore,
            read(second),
            "equal retry must preserve read_at and row version",
        )
        assertEquals(aheadBefore, read(alreadyAhead), "older cutoff must preserve higher progress")
        val firstAfterAdvance = read(first)
        markAll().andExpect(status().isNoContent)
        assertEquals(firstAfterAdvance, read(first), "repeat must not rewrite equal progress")
        assertSnapshot(SERVER_ONE, emptyList())
    }

    @Test
    fun departedScopeIsIgnoredAndARejoinUsesOnlyTheNewIncarnation() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        val visible = channel(120)
        seedActivity(SERVER_ONE, visible, 8)
        seedRead(SERVER_ONE, MEMBERSHIP_ONE, visible, 7)
        departScope(MEMBERSHIP_ONE)
        seedScope(SERVER_ONE, REJOIN_MEMBERSHIP, version = 9)
        upstream.page(SERVER_ONE, null, REJOIN_MEMBERSHIP, listOf(visible), version = 9)

        markAll().andExpect(status().isNoContent)
        assertEquals(0, countReads(MEMBERSHIP_ONE))
        assertEquals(REJOIN_MEMBERSHIP, read(visible)?.membershipId)
        assertEquals(8L, read(visible)?.sequence)
        assertSnapshot(SERVER_ONE, emptyList())
    }

    @Test
    fun allowedDifferentMembershipCannotMutate() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        val visible = channel(121)
        seedActivity(SERVER_ONE, visible, 8)
        upstream.page(SERVER_ONE, null, REJOIN_MEMBERSHIP, listOf(visible), version = 8)

        assertSafeProblem(503)
        assertEquals(0, countReads())
    }

    @Test
    fun serverWideVersionAdvanceDoesNotBlockMarkAllOrRewriteRetry() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE, version = 7)
        val visible = channel(123)
        seedActivity(SERVER_ONE, visible, 8)
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, listOf(visible), version = 8)

        markAll().andExpect(status().isNoContent)
        val original = read(visible)
        assertEquals(8L, original?.sequence)

        upstream.reset()
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, listOf(visible), version = 9)
        markAll().andExpect(status().isNoContent)
        assertEquals(original, read(visible), "retry must preserve read_at and row version")

        advanceActivity(visible, 9)
        assertSnapshot(SERVER_ONE, listOf(visible))
    }

    @Test
    @Timeout(15)
    fun departureDuringProviderLookupCannotLeaveReadProgressUnderTheInactiveScope() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        val visible = channel(122)
        seedActivity(SERVER_ONE, visible, 8)
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        upstream.page(
            SERVER_ONE,
            null,
            MEMBERSHIP_ONE,
            listOf(visible),
            entered = entered,
            release = release,
        )

        Executors.newSingleThreadExecutor().use { executor ->
            val request =
                executor.submit<Int> { checkNotNull(markAll().andReturn().response.status) }
            try {
                assertTrue(entered.await(5, TimeUnit.SECONDS), "provider lookup was not reached")
                departScope(MEMBERSHIP_ONE)
            } finally {
                release.countDown()
            }
            assertTrue(request.get(10, TimeUnit.SECONDS) in setOf(204, 503))
        }
        assertEquals(0, countReads(MEMBERSHIP_ONE))
        assertFalse(scopeActive(MEMBERSHIP_ONE))
    }

    @Test
    fun completeDenialSkipsOneServerWithoutAWrite() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        seedScope(SERVER_TWO, MEMBERSHIP_TWO)
        val denied = channel(130)
        val visible = channel(230)
        seedActivity(SERVER_ONE, denied, 5)
        seedActivity(SERVER_TWO, visible, 7)
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, emptyList(), status = 403)
        upstream.page(SERVER_TWO, null, MEMBERSHIP_TWO, listOf(visible))

        markAll().andExpect(status().isNoContent)
        assertEquals(null, read(denied))
        assertEquals(7L, read(visible)?.sequence)
    }

    @Test
    fun laterPageFailurePreservesEarlierServerCommitAndRetryCompletes() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        seedScope(SERVER_TWO, MEMBERSHIP_TWO)
        val first = channel(140)
        val second = channel(240)
        seedActivity(SERVER_ONE, first, 5)
        seedActivity(SERVER_TWO, second, 7)
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, listOf(first))
        upstream.page(SERVER_TWO, null, MEMBERSHIP_TWO, listOf(second), nextCursor = "later")
        upstream.page(
            SERVER_TWO,
            "later",
            MEMBERSHIP_TWO,
            emptyList(),
            body = "upstream-private-detail",
        )

        assertSafeProblem(503)
        val firstCommitted = read(first)
        assertEquals(5L, firstCommitted?.sequence)
        assertEquals(null, read(second), "incomplete visibility cannot start this server's writes")
        upstream.page(SERVER_TWO, "later", MEMBERSHIP_TWO, emptyList())
        markAll().andExpect(status().isNoContent)
        assertEquals(
            firstCommitted,
            read(first),
            "partial retry must not rewrite committed equal rows",
        )
        assertEquals(7L, read(second)?.sequence)
    }

    @Test
    @Timeout(15)
    fun timeoutAndMalformedProviderDataReturnSanitizedUnavailableWithoutMutation() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        val visible = channel(150)
        seedActivity(SERVER_ONE, visible, 5)
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, listOf(visible), delayMillis = 1500)
        assertSafeProblem(503)
        assertEquals(0, countReads())

        upstream.reset()
        upstream.page(
            SERVER_ONE,
            null,
            MEMBERSHIP_ONE,
            emptyList(),
            body = "upstream-private-detail",
        )
        assertSafeProblem(503)
        assertEquals(0, countReads())
        upstream.reset()
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, listOf(visible), echoedServer = SERVER_TWO)
        assertSafeProblem(503)
        assertEquals(0, countReads())
    }

    @Test
    fun trustedHeaderAloneSelectsTheUserAndResponsesHaveNoCorsApproval() {
        seedScope(SERVER_ONE, MEMBERSHIP_ONE)
        seedScope(SERVER_TWO, MEMBERSHIP_TWO, userId = OTHER_USER)
        val own = channel(160)
        val others = channel(260)
        seedActivity(SERVER_ONE, own, 5)
        seedActivity(SERVER_TWO, others, 7)
        upstream.page(SERVER_ONE, null, MEMBERSHIP_ONE, listOf(own))
        listOf(null, "not-a-uuid", "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA").forEach {
            assertSafeProblem(401, userId = it, body = """{"user_id":"$OTHER_USER"}""")
        }
        assertTrue(upstream.requests.isEmpty(), "invalid identity must not reach Servers")

        val suppliedIdentity =
            markAll(body = """{"user_id":"$OTHER_USER"}""")
                .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
                .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"))
                .andReturn()
                .response
        assertTrue(suppliedIdentity.status in setOf(204, 400))
        assertEquals(null, read(others))
        if (suppliedIdentity.status == 400) assertEquals(null, read(own))
        markAll().andExpect(status().isNoContent)
        assertEquals(5L, read(own)?.sequence)
        assertEquals(null, read(others))
        assertTrue(upstream.requests.all { it.userId == USER_ID })
        assertTrue(upstream.requests.all { it.serviceCredential == SERVICE_CREDENTIAL })
        assertTrue(upstream.requests.none { it.authorizationPresent || it.gatewayIdentityPresent })
    }

    private fun markAll(userId: String? = USER_ID.toString(), body: String? = null) =
        mockMvc.perform(
            post("/api/v1/notifications/read-all").also { request ->
                if (userId != null) request.header("X-Discordia-User-Id", userId)
                if (body != null) request.contentType(MediaType.APPLICATION_JSON).content(body)
            }
        )

    private fun assertSnapshot(serverId: UUID, unreadIds: List<UUID>) {
        val ids = unreadIds.joinToString(",") { "\"$it\"" }
        val expected =
            """{"server_id":"$serverId","has_unread":${unreadIds.isNotEmpty()},"unread_channel_ids":[$ids]}"""
        mockMvc
            .perform(
                get("/api/v1/notifications/servers/$serverId/unread")
                    .header("X-Discordia-User-Id", USER_ID)
            )
            .andExpect(status().isOk)
            .andExpect(content().json(expected, JsonCompareMode.STRICT))
    }

    private fun assertSafeProblem(
        expectedStatus: Int,
        userId: String? = USER_ID.toString(),
        body: String? = null,
    ) {
        val response =
            markAll(userId, body)
                .andExpect(status().`is`(expectedStatus))
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
                .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"))
                .andReturn()
                .response
        val text = response.contentAsString
        assertFalse(text.contains("upstream-private-detail"))
        assertFalse(text.contains(SERVICE_CREDENTIAL))
        assertFalse(text.contains(upstream.baseUrl.toString()))
        val problem = JsonMapper.builder().build().readTree(text)
        assertEquals(expectedStatus, problem.path("status").intValue())
        assertTrue(problem.path("title").stringValue().isNotBlank())
    }

    private fun seedScope(
        serverId: UUID,
        membershipId: UUID,
        version: Long = 7,
        userId: UUID = USER_ID,
    ) {
        jdbc.update(
            "INSERT INTO membership_read_scopes " +
                "(membership_id, server_id, user_id, access_version, changed_at) VALUES (?, ?, ?, ?, ?)",
            membershipId,
            serverId,
            userId,
            version,
            MEMBERSHIP_TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun seedActivity(
        serverId: UUID,
        channelId: UUID,
        sequence: Long,
        deleted: Boolean = false,
    ) {
        jdbc.update(
            "INSERT INTO channel_activity " +
                "(channel_id, server_id, latest_message_sequence, latest_message_at, is_deleted, " +
                "deleted_at, deletion_event_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
            channelId,
            serverId,
            sequence,
            MESSAGE_TIME.atOffset(ZoneOffset.UTC),
            deleted,
            if (deleted) REMOVAL_TIME.atOffset(ZoneOffset.UTC) else null,
            if (deleted) UUID.randomUUID() else null,
        )
        if (deleted) {
            // This fixture represents an already completed deletion, outside the cleanup worker.
            jdbc.update(
                "INSERT INTO channel_deletion_acks " +
                    "(event_id, channel_id, server_id, publication_status, received_at, " +
                    "published_at, updated_at) VALUES (?, ?, ?, 'published', ?, ?, ?)",
                UUID.randomUUID(),
                channelId,
                serverId,
                REMOVAL_TIME.atOffset(ZoneOffset.UTC),
                REMOVAL_TIME.atOffset(ZoneOffset.UTC),
                REMOVAL_TIME.atOffset(ZoneOffset.UTC),
            )
        }
    }

    private fun seedRead(serverId: UUID, membershipId: UUID, channelId: UUID, sequence: Long) {
        jdbc.update(
            "INSERT INTO channel_reads (membership_id, channel_id, server_id, read_sequence, read_at) " +
                "VALUES (?, ?, ?, ?, ?)",
            membershipId,
            channelId,
            serverId,
            sequence,
            MESSAGE_TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun advanceActivity(channelId: UUID, sequence: Long) {
        jdbc.update(
            "UPDATE channel_activity SET latest_message_sequence = ? WHERE channel_id = ?",
            sequence,
            channelId,
        )
    }

    private fun departScope(membershipId: UUID) {
        TransactionTemplate(transactionManager).executeWithoutResult {
            jdbc.update(
                "UPDATE membership_read_scopes SET is_active = false, access_version = access_version + 1, " +
                    "removed_at = ? WHERE membership_id = ?",
                REMOVAL_TIME.atOffset(ZoneOffset.UTC),
                membershipId,
            )
            jdbc.update("DELETE FROM channel_reads WHERE membership_id = ?", membershipId)
        }
    }

    private fun scopeActive(membershipId: UUID): Boolean =
        checkNotNull(
            jdbc.queryForObject(
                "SELECT is_active FROM membership_read_scopes WHERE membership_id = ?",
                Boolean::class.java,
                membershipId,
            )
        )

    private fun countReads(membershipId: UUID? = null): Int =
        checkNotNull(
            if (membershipId == null)
                jdbc.queryForObject("SELECT count(*) FROM channel_reads", Int::class.java)
            else
                jdbc.queryForObject(
                    "SELECT count(*) FROM channel_reads WHERE membership_id = ?",
                    Int::class.java,
                    membershipId,
                )
        )

    private fun read(channelId: UUID): ReadRow? =
        jdbc
            .query(
                "SELECT membership_id, read_sequence, read_at::text, xmin::text " +
                    "FROM channel_reads WHERE channel_id = ?",
                { rs, _ ->
                    ReadRow(
                        rs.getObject(1, UUID::class.java),
                        rs.getLong(2),
                        rs.getString(3),
                        rs.getString(4),
                    )
                },
                channelId,
            )
            .singleOrNull()

    private fun assertPageRequest(request: VisibilityRequest, serverId: UUID, cursor: String?) {
        val body = JsonMapper.builder().build().readTree(request.body)
        assertEquals("POST", request.method)
        assertEquals(USER_ID, request.userId)
        assertEquals(serverId, request.serverId)
        assertEquals(100, body.path("limit").intValue())
        if (cursor == null) assertFalse(body.has("cursor"))
        else assertEquals(cursor, body.path("cursor").stringValue())
        assertEquals(SERVICE_CREDENTIAL, request.serviceCredential)
        assertFalse(request.authorizationPresent)
        assertFalse(request.gatewayIdentityPresent)
    }

    companion object {
        private val USER_ID = channel(1)
        private val OTHER_USER = channel(2)
        private val SERVER_ONE = channel(3)
        private val SERVER_TWO = channel(4)
        private val MEMBERSHIP_ONE = channel(5)
        private val MEMBERSHIP_TWO = channel(6)
        private val REJOIN_MEMBERSHIP = channel(7)
        private val MEMBERSHIP_TIME = Instant.parse("2025-01-02T03:00:00Z")
        private val MESSAGE_TIME = Instant.parse("2025-01-02T03:04:00Z")
        private val REMOVAL_TIME = Instant.parse("2025-01-02T03:08:00Z")
        private val upstream = MarkAllServersStub()

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_mark_all_workflow_test")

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
            registry.add("discordia.channel-read.unread-enabled") { true }
            registry.add("discordia.channel-read.unread-deadline") { "4s" }
            registry.add("discordia.channel-read.servers-base-url") { upstream.baseUrl.toString() }
            registry.add("discordia.channel-read.servers-access-path") { ACCESS_PATH }
            registry.add("discordia.channel-read.connect-timeout") { "100ms" }
            registry.add("discordia.channel-read.response-timeout") { "1s" }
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

private data class ReadRow(
    val membershipId: UUID,
    val sequence: Long,
    val readAt: String,
    val rowVersion: String,
)

private data class VisibilityRequest(
    val method: String,
    val body: String,
    val userId: UUID?,
    val serverId: UUID?,
    val serviceCredential: String?,
    val authorizationPresent: Boolean,
    val gatewayIdentityPresent: Boolean,
)

private data class VisibilityPage(
    val status: Int,
    val body: String,
    val delayMillis: Long = 0,
    val entered: CountDownLatch? = null,
    val release: CountDownLatch? = null,
)

private class MarkAllServersStub : AutoCloseable {
    val requests = CopyOnWriteArrayList<VisibilityRequest>()
    private val pages = java.util.concurrent.ConcurrentHashMap<Pair<UUID, String>, VisibilityPage>()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    private val executor = Executors.newVirtualThreadPerTaskExecutor()
    val baseUrl: URI

    init {
        server.executor = executor
        server.createContext(ACCESS_PATH) { exchange -> handle(exchange) }
        server.start()
        baseUrl = URI.create("http://127.0.0.1:${server.address.port}")
    }

    fun reset() {
        requests.clear()
        pages.clear()
    }

    fun page(
        serverId: UUID,
        cursor: String?,
        membershipId: UUID,
        channelIds: List<UUID>,
        version: Long = 7,
        nextCursor: String? = null,
        status: Int = 200,
        body: String = visibilityBody(serverId, membershipId, version, channelIds, nextCursor),
        echoedServer: UUID = serverId,
        delayMillis: Long = 0,
        entered: CountDownLatch? = null,
        release: CountDownLatch? = null,
    ) {
        val responseBody =
            if (echoedServer == serverId) body
            else visibilityBody(echoedServer, membershipId, version, channelIds, nextCursor)
        pages[serverId to (cursor ?: FIRST_PAGE)] =
            VisibilityPage(status, responseBody, delayMillis, entered, release)
    }

    private fun handle(exchange: HttpExchange) {
        val body = exchange.requestBody.use { String(it.readAllBytes()) }
        val tree = runCatching { JsonMapper.builder().build().readTree(body) }.getOrNull()
        val serverId =
            runCatching { UUID.fromString(tree?.path("server_id")?.stringValue()) }.getOrNull()
        val userId =
            runCatching { UUID.fromString(tree?.path("user_id")?.stringValue()) }.getOrNull()
        val cursor = tree?.path("cursor")?.takeIf { !it.isMissingNode }?.stringValue()
        requests +=
            VisibilityRequest(
                exchange.requestMethod,
                body,
                userId,
                serverId,
                exchange.requestHeaders.getFirst(SERVICE_AUTH_HEADER),
                exchange.requestHeaders.containsKey("Authorization"),
                exchange.requestHeaders.containsKey("X-Discordia-User-Id"),
            )
        val page =
            if (exchange.requestHeaders.getFirst(SERVICE_AUTH_HEADER) != SERVICE_CREDENTIAL)
                VisibilityPage(401, "{}")
            else pages[serverId to (cursor ?: FIRST_PAGE)] ?: VisibilityPage(500, "{}")
        send(exchange, page)
    }

    private fun send(exchange: HttpExchange, page: VisibilityPage) {
        page.entered?.countDown()
        page.release?.await(5, TimeUnit.SECONDS)
        if (page.delayMillis > 0) Thread.sleep(page.delayMillis)
        val bytes = page.body.toByteArray()
        exchange.responseHeaders.set("Content-Type", "application/json")
        runCatching {
            exchange.sendResponseHeaders(page.status, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
    }

    override fun close() {
        server.stop(0)
        executor.shutdown()
        if (!executor.awaitTermination(2, TimeUnit.SECONDS)) executor.shutdownNow()
    }
}

private fun visibilityBody(
    serverId: UUID,
    membershipId: UUID,
    version: Long,
    channelIds: List<UUID>,
    nextCursor: String?,
): String {
    val ids = channelIds.joinToString(",") { "\"$it\"" }
    val cursor = nextCursor?.let { "\"$it\"" } ?: "null"
    return """{"allowed":true,"server_id":"$serverId","membership_id":"$membershipId","access_version":$version,"text_channel_ids":[$ids],"next_cursor":$cursor}"""
}

private fun channel(value: Long): UUID = UUID(0, value)

private const val FIRST_PAGE = "<first>"
private const val ACCESS_PATH = "/internal/v1/channel-access-decisions"
private const val SERVICE_AUTH_HEADER = "X-Test-Service-Authorization"
private const val SERVICE_CREDENTIAL = "fixture-credential"
