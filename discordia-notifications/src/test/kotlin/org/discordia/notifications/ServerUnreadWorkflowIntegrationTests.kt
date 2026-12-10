package org.discordia.notifications

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.URI
import java.time.Instant
import java.time.ZoneOffset
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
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
import org.springframework.beans.factory.annotation.Qualifier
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
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.content
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName
import tools.jackson.databind.json.JsonMapper

/** Exercises the provisional paged Servers decision and owned unread state through the GET API. */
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
class ServerUnreadWorkflowIntegrationTests {

    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private lateinit var mappings:
        org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping

    @BeforeEach
    fun resetState() {
        upstream.reset()
        jdbc.execute(
            "TRUNCATE notification_history, channel_mentions, channel_deletion_acks, channel_reads, channel_activity"
        )
        jdbc.update("DELETE FROM membership_read_scopes")
        seedScope(MEMBERSHIP_ID, 7)
    }

    @Test
    fun unreadGateWithoutReadGateDoesNotRegisterGlobalReadAll() {
        val paths = mappings.handlerMethods.keys.flatMap { it.patternValues }
        assertFalse("/api/v1/notifications/read-all" in paths)
    }

    @Test
    fun personalMutePersistsThroughHttpAndNeverMarksAnEmptyOrActiveChannelRead() {
        val visible = channel(41)
        upstream.page(null, listOf(visible))
        val mutePath = "/api/v1/notifications/servers/$SERVER_ID/channels/$visible/mute"
        mockMvc
            .perform(
                put(mutePath)
                    .header("X-Discordia-User-Id", USER_ID)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"muted":true}""")
            )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.muted_channel_ids[0]").value(visible.toString()))
        val snapshotPath =
            "/api/v1/notifications/servers/$SERVER_ID/unread?include_alert_state=true"
        mockMvc
            .perform(get(snapshotPath).header("X-Discordia-User-Id", USER_ID))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.has_unread").value(false))
            .andExpect(jsonPath("$.alert_state.server_muted").value(false))
            .andExpect(jsonPath("$.alert_state.muted_channel_ids[0]").value(visible.toString()))
        seedActivity(visible, 7)
        mockMvc
            .perform(get(snapshotPath).header("X-Discordia-User-Id", USER_ID))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.has_unread").value(true))
            .andExpect(jsonPath("$.alert_state.muted_channel_ids[0]").value(visible.toString()))
        mockMvc
            .perform(
                put(mutePath)
                    .header("X-Discordia-User-Id", USER_ID)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"muted":false}""")
            )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.muted_channel_ids").isEmpty)
        assertSnapshot(listOf(visible))
        assertEquals(0, count("channel_reads"))
    }

    @Test
    fun ownerOrMemberGetsOnlyChannelsAheadOfTheirReadProgress() {
        val unread = channel(11)
        val equal = channel(12)
        seedActivity(unread, 5)
        seedActivity(equal, 5)
        seedRead(equal, 5)
        upstream.page(null, listOf(unread, equal))

        assertSnapshot(listOf(unread))

        seedRead(unread, 6)
        assertSnapshot(emptyList())
    }

    @Test
    fun activityBeforeAdmissionAndAfterAReadCutoffIsObservedWithoutPlaceholders() {
        val channel = channel(13)
        jdbc.update("DELETE FROM membership_read_scopes")
        seedActivity(channel, 7)
        assertEquals(0, count("channel_reads"))
        seedScope(MEMBERSHIP_ID, 7)
        upstream.page(null, listOf(channel))

        assertSnapshot(listOf(channel))
        seedRead(channel, 7)
        assertSnapshot(emptyList())

        // An activity advance, including one caused by the caller's own send, cannot move read
        // progress.
        jdbc.update(
            "UPDATE channel_activity SET latest_message_sequence = 8 WHERE channel_id = ?",
            channel,
        )
        assertSnapshot(listOf(channel))
        assertEquals(
            7L,
            jdbc.queryForObject(
                "SELECT read_sequence FROM channel_reads WHERE channel_id = ?",
                Long::class.java,
                channel,
            ),
        )
    }

    @Test
    fun twoFullVisibilityPagesFilterAndSortTheCompleteServerSnapshot() {
        val firstPage = (100L..199L).map(::channel)
        val secondPage = listOf(channel(2), channel(300), channel(301), channel(302))
        val firstUnread = channel(100)
        val secondUnread = channel(2)
        val deleted = channel(300)
        val wrongServer = channel(301)
        val noActivity = channel(302)
        val hidden = channel(400)
        val voice = channel(401)
        seedActivity(firstUnread, 9)
        seedActivity(secondUnread, 4)
        seedActivity(deleted, 5, deleted = true)
        seedActivity(wrongServer, 6, serverId = OTHER_SERVER_ID)
        seedActivity(hidden, 8)
        seedActivity(voice, 8)
        upstream.page(null, firstPage, nextCursor = "page-two")
        upstream.page("page-two", secondPage)

        assertSnapshot(listOf(secondUnread, firstUnread))
        assertEquals(2, upstream.requests.size)
        assertPageRequest(upstream.requests[0], null)
        assertPageRequest(upstream.requests[1], "page-two")
        assertFalse(upstream.requests.any { it.body.contains("channel_id") })
        assertTrue(secondPage.contains(noActivity), "an authorized channel needs no activity row")
    }

    @Test
    fun aRejoinNeverUsesTheDepartedMembershipRead() {
        val visible = channel(14)
        seedActivity(visible, 10)
        seedRead(visible, 10)
        jdbc.update(
            "UPDATE membership_read_scopes SET is_active = false, access_version = 8, " +
                "removed_at = ? WHERE membership_id = ?",
            REMOVAL_TIME.atOffset(ZoneOffset.UTC),
            MEMBERSHIP_ID,
        )
        seedScope(REJOIN_MEMBERSHIP_ID, 9)
        upstream.membershipId = REJOIN_MEMBERSHIP_ID
        upstream.accessVersion = 9
        upstream.page(null, listOf(visible))

        assertSnapshot(listOf(visible))
    }

    @Test
    fun allowedMembershipAheadOfProjectionIsUnavailableButCurrentDenialWinsOverStaleScope() {
        upstream.membershipId = REJOIN_MEMBERSHIP_ID
        upstream.page(null, listOf(channel(15)))
        assertProblem(503)

        upstream.page(null, emptyList(), status = 403)
        assertProblem(404)
    }

    @Test
    fun invalidServerAndTrustedIdentityHaveStableSafeFailures() {
        listOf("not-a-uuid", "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA").forEach { serverId ->
            assertProblem(400, serverId = serverId)
        }
        listOf(null, "not-a-uuid", "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA").forEach { userId ->
            assertProblem(401, userId = userId)
        }
        assertTrue(upstream.requests.isEmpty(), "invalid transport input must not call Servers")
    }

    @Test
    @Timeout(10)
    fun providerTimeoutAndMalformedPagesNeverReturnAPartialSnapshot() {
        val visible = channel(16)
        seedActivity(visible, 1)
        upstream.page(null, listOf(visible), delayMillis = 1500)
        assertProblem(503)

        upstream.reset()
        upstream.page(null, listOf(visible), nextCursor = "late-page")
        upstream.page("late-page", emptyList(), body = "upstream-private-token")
        assertProblem(503)
    }

    @Test
    fun mixedPageIdentityOrVersionAndRepeatedCursorAreRejected() {
        val visible = channel(17)
        seedActivity(visible, 1)
        val inconsistentPages =
            listOf(
                UnreadPage(200, pageBody(listOf(visible), MEMBERSHIP_ID, 7, "next")) to
                    UnreadPage(200, pageBody(emptyList(), REJOIN_MEMBERSHIP_ID, 7)),
                UnreadPage(200, pageBody(listOf(visible), MEMBERSHIP_ID, 7, "next")) to
                    UnreadPage(200, pageBody(emptyList(), MEMBERSHIP_ID, 8)),
                UnreadPage(200, pageBody(listOf(visible), MEMBERSHIP_ID, 7, "next")) to
                    UnreadPage(200, pageBody(emptyList(), MEMBERSHIP_ID, 7, "next")),
            )
        inconsistentPages.forEach { (first, second) ->
            upstream.reset()
            upstream.respond(null, first)
            upstream.respond("next", second)
            assertProblem(503)
            assertEquals(2, upstream.requests.size, "later pages must be fetched before success")
        }
    }

    @Test
    fun invalidPageIdsSizeAndEchoedServerAreRejected() {
        val malformed =
            listOf(
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel_ids":["NOT-A-UUID"],"next_cursor":null}""",
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel_ids":["AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA"],"next_cursor":null}""",
                """{"allowed":true,"server_id":"$OTHER_SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel_ids":[],"next_cursor":null}""",
                pageBody((1L..101L).map(::channel), MEMBERSHIP_ID, 7),
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":0,"text_channel_ids":[],"next_cursor":null}""",
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel_ids":[],"next_cursor":""}""",
            )
        malformed.forEach { body ->
            upstream.reset()
            upstream.page(null, emptyList(), body = body)
            assertProblem(503)
        }
    }

    @Test
    fun laterDenialAndAnAllowedFalsePageAreNotPartialSuccesses() {
        val visible = channel(18)
        seedActivity(visible, 1)
        upstream.page(null, listOf(visible), nextCursor = "late")
        upstream.page("late", emptyList(), status = 404)
        assertProblem(404)

        upstream.reset()
        upstream.page(null, emptyList(), body = """{"allowed":false}""")
        assertProblem(404)
    }

    @Test
    fun unexpectedProviderStatusIsUnavailableWithoutPrivateResponseDetail() {
        upstream.page(null, emptyList(), status = 500, body = "upstream-private-token")
        assertProblem(503)
    }

    private fun assertSnapshot(unreadIds: List<UUID>) {
        val ids = unreadIds.joinToString(",") { "\"$it\"" }
        val expected =
            """{"server_id":"$SERVER_ID","has_unread":${unreadIds.isNotEmpty()},"unread_channel_ids":[$ids]}"""
        mockMvc
            .perform(unreadRequest())
            .andExpect { result ->
                if (result.response.status != 200) {
                    throw AssertionError(
                        "Unread snapshot status: ${result.response.status}",
                        result.resolvedException,
                    )
                }
            }
            .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
            .andExpect(content().json(expected, JsonCompareMode.STRICT))
            .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
            .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"))
    }

    private fun assertProblem(
        expectedStatus: Int,
        serverId: String = SERVER_ID.toString(),
        userId: String? = USER_ID.toString(),
    ) {
        val response =
            mockMvc
                .perform(unreadRequest(serverId, userId))
                .andExpect(status().`is`(expectedStatus))
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
                .andReturn()
                .response
        assertFalse(response.contentAsString.contains("upstream-private-token"))
        assertFalse(response.contentAsString.contains("fixture-credential"))
        assertFalse(response.contentAsString.contains(upstream.baseUrl.toString()))
        assertFalse(response.contentAsString.contains("unread_channel_ids"))
        val problem = JsonMapper.builder().build().readTree(response.contentAsString)
        assertEquals(expectedStatus, problem.path("status").intValue())
        assertTrue(problem.path("title").stringValue().isNotBlank())
    }

    private fun unreadRequest(
        serverId: String = SERVER_ID.toString(),
        userId: String? = USER_ID.toString(),
    ) =
        get("/api/v1/notifications/servers/$serverId/unread").also { request ->
            if (userId != null) request.header("X-Discordia-User-Id", userId)
        }

    private fun seedScope(membershipId: UUID, version: Long) {
        jdbc.update(
            "INSERT INTO membership_read_scopes " +
                "(membership_id, server_id, user_id, access_version, changed_at) " +
                "VALUES (?, ?, ?, ?, ?)",
            membershipId,
            SERVER_ID,
            USER_ID,
            version,
            MEMBERSHIP_TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun seedActivity(
        channelId: UUID,
        sequence: Long,
        serverId: UUID = SERVER_ID,
        deleted: Boolean = false,
    ) {
        jdbc.update(
            "INSERT INTO channel_activity " +
                "(channel_id, server_id, latest_message_sequence, latest_message_at, " +
                "is_deleted, deleted_at, deletion_event_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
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

    private fun seedRead(channelId: UUID, sequence: Long) {
        jdbc.update(
            "INSERT INTO channel_reads (membership_id, channel_id, server_id, read_sequence, read_at) " +
                "VALUES (?, ?, ?, ?, ?) ON CONFLICT (membership_id, channel_id) " +
                "DO UPDATE SET read_sequence = EXCLUDED.read_sequence, read_at = EXCLUDED.read_at",
            MEMBERSHIP_ID,
            channelId,
            SERVER_ID,
            sequence,
            MESSAGE_TIME.atOffset(ZoneOffset.UTC),
        )
    }

    private fun count(table: String): Int =
        checkNotNull(jdbc.queryForObject("SELECT count(*) FROM $table", Int::class.java))

    private fun assertPageRequest(request: UnreadRequest, cursor: String?) {
        val body = JsonMapper.builder().build().readTree(request.body)
        assertEquals("POST", request.method)
        assertEquals(USER_ID.toString(), body.path("user_id").stringValue())
        assertEquals(SERVER_ID.toString(), body.path("server_id").stringValue())
        assertEquals(100, body.path("limit").intValue())
        assertFalse(body.has("channel_id"))
        if (cursor == null) assertFalse(body.has("cursor"))
        else assertEquals(cursor, body.path("cursor").stringValue())
        assertEquals(SERVICE_CREDENTIAL, request.serviceCredential)
        assertFalse(request.authorizationPresent)
        assertFalse(request.gatewayIdentityPresent)
    }

    companion object {
        private val USER_ID = channel(1)
        private val SERVER_ID = channel(3)
        private val OTHER_SERVER_ID = channel(4)
        private val MEMBERSHIP_ID = channel(5)
        private val REJOIN_MEMBERSHIP_ID = channel(6)
        private val MEMBERSHIP_TIME = Instant.parse("2025-01-02T03:00:00Z")
        private val MESSAGE_TIME = Instant.parse("2025-01-02T03:04:00Z")
        private val REMOVAL_TIME = Instant.parse("2025-01-02T03:08:00Z")
        private val upstream = ServerUnreadStubProvider()

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_unread_workflow_test")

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
            registry.add("discordia.channel-read.enabled") { false }
            registry.add("discordia.channel-read.unread-enabled") { true }
            registry.add("discordia.channel-read.unread-deadline") { "4s" }
            registry.add("discordia.channel-read.servers-base-url") { upstream.baseUrl.toString() }
            registry.add("discordia.channel-read.servers-access-path") { ACCESS_PATH }
            // Allow cold JVM/HTTP startup; the timeout case deliberately exceeds this fixture
            // bound.
            registry.add("discordia.channel-read.connect-timeout") { "1s" }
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

/** Confirms both write and unread routes stay absent in a default-off application context. */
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
class ServerUnreadDisabledIntegrationTests {
    @Autowired private lateinit var mockMvc: MockMvc
    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private lateinit var mappings:
        org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping

    @Test
    fun defaultConfigurationRegistersNeitherUnreadNorMarkReadRoute() {
        val paths = mappings.handlerMethods.keys.flatMap { it.patternValues }
        assertFalse(paths.any { it.endsWith("/unread") })
        assertFalse(paths.any { it.endsWith("/read-progress") })
        assertFalse("/api/v1/notifications/read-all" in paths)
        mockMvc
            .perform(get("/api/v1/notifications/servers/" + channel(3) + "/unread"))
            .andExpect(status().isNotFound)
    }

    companion object {
        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_unread_disabled_test")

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
        }
    }
}

private data class UnreadRequest(
    val method: String,
    val body: String,
    val serviceCredential: String?,
    val authorizationPresent: Boolean,
    val gatewayIdentityPresent: Boolean,
)

private data class UnreadPage(val status: Int, val body: String, val delayMillis: Long = 0)

private class ServerUnreadStubProvider : AutoCloseable {
    val requests = CopyOnWriteArrayList<UnreadRequest>()
    var membershipId: UUID = channel(5)
    var accessVersion: Long = 7
    private val pages = mutableMapOf<String, UnreadPage>()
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
        membershipId = channel(5)
        accessVersion = 7
        page(null, emptyList())
    }

    fun page(
        cursor: String?,
        channelIds: List<UUID>,
        nextCursor: String? = null,
        status: Int = 200,
        body: String = pageBody(channelIds, membershipId, accessVersion, nextCursor),
        delayMillis: Long = 0,
    ) = respond(cursor, UnreadPage(status, body, delayMillis))

    fun respond(cursor: String?, response: UnreadPage) {
        pages[cursor ?: FIRST_PAGE] = response
    }

    private fun handle(exchange: HttpExchange) {
        val body = exchange.requestBody.use { String(it.readAllBytes()) }
        requests +=
            UnreadRequest(
                exchange.requestMethod,
                body,
                exchange.requestHeaders.getFirst(SERVICE_AUTH_HEADER),
                exchange.requestHeaders.containsKey("Authorization"),
                exchange.requestHeaders.containsKey("X-Discordia-User-Id"),
            )
        if (exchange.requestHeaders.getFirst(SERVICE_AUTH_HEADER) != SERVICE_CREDENTIAL) {
            send(exchange, UnreadPage(401, "{}"))
            return
        }
        val cursor =
            runCatching { JsonMapper.builder().build().readTree(body).path("cursor").stringValue() }
                .getOrNull()
        send(exchange, pages[cursor ?: FIRST_PAGE] ?: UnreadPage(500, "{}"))
    }

    private fun send(exchange: HttpExchange, page: UnreadPage) {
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
        if (!executor.awaitTermination(2, TimeUnit.SECONDS)) {
            executor.shutdownNow()
            check(executor.awaitTermination(2, TimeUnit.SECONDS)) {
                "Unread stub executor did not terminate"
            }
        }
    }
}

private fun pageBody(
    channelIds: List<UUID>,
    membershipId: UUID,
    accessVersion: Long,
    nextCursor: String? = null,
): String {
    val ids = channelIds.joinToString(",") { "\"$it\"" }
    val cursor = nextCursor?.let { "\"$it\"" } ?: "null"
    return """{"allowed":true,"server_id":"${channel(3)}","membership_id":"$membershipId","access_version":$accessVersion,"text_channel_ids":[$ids],"next_cursor":$cursor}"""
}

private fun channel(value: Long): UUID = UUID(0, value)

private const val FIRST_PAGE = "<first>"
private const val ACCESS_PATH = "/internal/v1/channel-access-decisions"
private const val SERVICE_AUTH_HEADER = "X-Test-Service-Authorization"
private const val SERVICE_CREDENTIAL = "fixture-credential"
