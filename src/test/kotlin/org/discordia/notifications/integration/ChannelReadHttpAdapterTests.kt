package org.discordia.notifications.integration

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.URI
import java.net.http.HttpClient
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelAccessDecision
import org.discordia.notifications.application.ChannelAccessRequest
import org.discordia.notifications.application.CommittedChannelSequenceDecision
import org.discordia.notifications.application.CommittedChannelSequenceRequest
import org.discordia.notifications.application.DependencyUnavailableException
import org.discordia.notifications.config.JacksonConfiguration
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.json.JsonMapper

@Timeout(10)
class ChannelReadHttpAdapterTests {

    private lateinit var server: HttpServer
    private lateinit var executor: ExecutorService
    private val requests = CopyOnWriteArrayList<CapturedRequest>()
    private val stalledResponses = CopyOnWriteArrayList<StalledResponse>()

    @BeforeEach
    fun startServer() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        executor = Executors.newVirtualThreadPerTaskExecutor()
        server.executor = executor
        server.start()
    }

    @AfterEach
    fun stopServer() {
        stalledResponses.forEach { it.releaseBody.countDown() }
        server.stop(0)
        executor.shutdown()
        if (!executor.awaitTermination(2, TimeUnit.SECONDS)) {
            executor.shutdownNow()
            assertTrue(
                executor.awaitTermination(2, TimeUnit.SECONDS),
                "Channel-read HTTP test executor did not terminate",
            )
        }
    }

    @Test
    fun sendsExactServerScopedAccessRequestAndServiceCredential() {
        respond(
            ACCESS_PATH,
            200,
            """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel":true}""",
        )

        val decision = accessAdapter().decide(accessRequest())

        assertEquals(ChannelAccessDecision.Allowed(SERVER_ID, MEMBERSHIP_ID, 7), decision)
        assertEquals(
            CapturedRequest(
                "POST",
                ACCESS_PATH,
                "application/json",
                SERVICE_CREDENTIAL,
                """{"user_id":"$USER_ID","server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID"}""",
            ),
            requests.single(),
        )
    }

    @Test
    fun outboundRequestsDoNotForwardBearerOrGatewayHeaders() {
        respond(ACCESS_PATH, 200, validAccessResponse())

        accessAdapter().decide(accessRequest())

        val request = requests.single()
        assertNull(request.authorization)
        assertNull(request.userIdHeader)
        assertNull(request.sessionIdHeader)
        assertNull(request.securityVersionHeader)
    }

    @Test
    fun denialDoesNotRequireOrExposeChannelDetails() {
        respond(ACCESS_PATH, 403, """{"allowed":false}""")

        assertEquals(ChannelAccessDecision.Denied, accessAdapter().decide(accessRequest()))
    }

    @Test
    fun accessSuccessAllowsAdditiveUnknownFields() {
        respond(
            ACCESS_PATH,
            200,
            """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel":true,"future_field":{"nested":1}}""",
        )

        assertEquals(
            ChannelAccessDecision.Allowed(SERVER_ID, MEMBERSHIP_ID, 7),
            accessAdapter().decide(accessRequest()),
        )
    }

    @Test
    fun sendsExactCommittedSequenceRequestAndDecodesEcho() {
        respond(
            SEQUENCE_PATH,
            200,
            """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","sequence":"42","committed":true}""",
        )

        val decision = sequenceAdapter().confirm(sequenceRequest())

        assertEquals(
            CommittedChannelSequenceDecision.Committed(SERVER_ID, CHANNEL_ID, 42),
            decision,
        )
        assertEquals(
            CapturedRequest(
                "POST",
                SEQUENCE_PATH,
                "application/json",
                SERVICE_CREDENTIAL,
                """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","sequence":"42"}""",
            ),
            requests.single(),
        )
    }

    @Test
    fun uncommittedSequenceIsRejectedWithoutTrustingDetails() {
        respond(SEQUENCE_PATH, 409, """{"committed":false}""")

        assertEquals(
            CommittedChannelSequenceDecision.Rejected,
            sequenceAdapter().confirm(sequenceRequest()),
        )
    }

    @Test
    fun committedSuccessAllowsAdditiveUnknownFields() {
        respond(
            SEQUENCE_PATH,
            200,
            """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","sequence":"42","committed":true,"retention":"active"}""",
        )

        assertEquals(
            CommittedChannelSequenceDecision.Committed(SERVER_ID, CHANNEL_ID, 42),
            sequenceAdapter().confirm(sequenceRequest()),
        )
    }

    @Test
    fun accessAndSequenceTimeoutMalformedJsonAndUnexpectedStatusAreSafeFailures() {
        assertSafeFailures(
            path = ACCESS_PATH,
            invoke = { accessAdapter().decide(accessRequest()) },
            malformed = """{"allowed":true,"server_id":"not-a-uuid"}""",
        )

        assertSafeFailures(
            path = SEQUENCE_PATH,
            invoke = { sequenceAdapter().confirm(sequenceRequest()) },
            malformed = """{"committed":true,"sequence":42}""",
        )
    }

    @Test
    fun serversBodyStallAfterHeadersHonorsTheResponseTimeout() {
        assertPostHeaderBodyStallTimesOut(
            path = ACCESS_PATH,
            body = validAccessResponse(),
            invoke = {
                accessAdapter(responseTimeout = STALLED_RESPONSE_TIMEOUT).decide(accessRequest())
            },
        )
    }

    @Test
    fun communicationsBodyStallAfterHeadersHonorsTheResponseTimeout() {
        assertPostHeaderBodyStallTimesOut(
            path = SEQUENCE_PATH,
            body = validSequenceResponse(),
            invoke = {
                sequenceAdapter(responseTimeout = STALLED_RESPONSE_TIMEOUT)
                    .confirm(sequenceRequest())
            },
        )
    }

    @Test
    fun rejectsSuccessfulResponsesThatExceedTheDefaultBodyLimit() {
        respond(ACCESS_PATH, 200, paddedAccessResponse(MAX_RESPONSE_BYTES + 1))

        assertFailsWith<DependencyUnavailableException> { accessAdapter().decide(accessRequest()) }
    }

    @Test
    fun rejectsMalformedUtf8InSuccessfulResponses() {
        val malformedBody =
            validAccessResponse().toByteArray(StandardCharsets.UTF_8) +
                byteArrayOf(0xC3.toByte(), 0x28)
        respondBytes(ACCESS_PATH, 200, malformedBody)

        assertFailsWith<DependencyUnavailableException> { accessAdapter().decide(accessRequest()) }
    }

    @Test
    fun rejectsOversizedChunkedResponsesWithoutContentLength() {
        respondChunked(
            ACCESS_PATH,
            200,
            paddedAccessResponse(MAX_RESPONSE_BYTES + 1).toByteArray(StandardCharsets.UTF_8),
        )

        assertFailsWith<DependencyUnavailableException> { accessAdapter().decide(accessRequest()) }
    }

    @Test
    fun rejectsOversizedErrorResponsesWithoutExposingTheirBody() {
        respond(ACCESS_PATH, 500, "sensitive:" + "x".repeat(MAX_RESPONSE_BYTES))

        val failure =
            assertFailsWith<DependencyUnavailableException> {
                accessAdapter().decide(accessRequest())
            }

        assertEquals("Dependency unavailable", failure.message)
        assertTrue(!failure.message.orEmpty().contains("sensitive"))
    }

    @Test
    fun acceptsASuccessfulResponseAtTheExactBodyLimit() {
        val body = paddedAccessResponse(MAX_RESPONSE_BYTES)
        assertEquals(MAX_RESPONSE_BYTES, body.toByteArray(StandardCharsets.UTF_8).size)
        respond(ACCESS_PATH, 200, body)

        assertEquals(
            ChannelAccessDecision.Allowed(SERVER_ID, MEMBERSHIP_ID, 7),
            accessAdapter().decide(accessRequest()),
        )
    }

    @Test
    fun successfulResponsesRequireAJsonCompatibleContentType() {
        listOf(null, "text/plain", "application/octet-stream").forEach { contentType ->
            respond(ACCESS_PATH, 200, validAccessResponse(), contentType)

            assertFailsWith<DependencyUnavailableException>(contentType ?: "missing") {
                accessAdapter().decide(accessRequest())
            }

            server.removeContext(ACCESS_PATH)
            requests.clear()
        }
    }

    @Test
    fun interruptedRequestsReturnSafeFailureAndRestoreTheInterruptFlag() {
        respond(ACCESS_PATH, 200, validAccessResponse())
        val current = Thread.currentThread()
        current.interrupt()

        try {
            val failure =
                assertFailsWith<DependencyUnavailableException> {
                    accessAdapter().decide(accessRequest())
                }
            assertEquals("Dependency unavailable", failure.message)
            assertTrue(current.isInterrupted)
        } finally {
            Thread.interrupted()
        }
    }

    @Test
    fun acceptsStructuredJsonMediaTypesOnSuccessfulResponses() {
        listOf("application/json; charset=utf-8", "application/problem+json").forEach { contentType
            ->
            respond(ACCESS_PATH, 200, validAccessResponse(), contentType)

            assertEquals(
                ChannelAccessDecision.Allowed(SERVER_ID, MEMBERSHIP_ID, 7),
                accessAdapter().decide(accessRequest()),
            )

            server.removeContext(ACCESS_PATH)
            requests.clear()
        }
    }

    @Test
    fun stubRejectsMissingAndWrongServiceCredentials() {
        respondOnlyToAuthenticatedRequests(ACCESS_PATH, validAccessResponse())

        listOf(
                InternalRequestAuthenticator { _ -> },
                InternalRequestAuthenticator { request ->
                    request.header(SERVICE_AUTH_HEADER, "wrong-credential")
                },
            )
            .forEach { authenticator ->
                assertFailsWith<DependencyUnavailableException> {
                    accessAdapter(authenticator).decide(accessRequest())
                }
            }

        assertEquals(
            ChannelAccessDecision.Allowed(SERVER_ID, MEMBERSHIP_ID, 7),
            accessAdapter().decide(accessRequest()),
        )
    }

    @Test
    fun rejectsCommunicationsEchoMismatches() {
        val mismatches =
            listOf(
                """{"server_id":"$OTHER_SERVER_ID","channel_id":"$CHANNEL_ID","sequence":"42","committed":true}""",
                """{"server_id":"$SERVER_ID","channel_id":"$OTHER_CHANNEL_ID","sequence":"42","committed":true}""",
                """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","sequence":"41","committed":true}""",
            )

        mismatches.forEach { body ->
            respond(SEQUENCE_PATH, 200, body)
            assertFailsWith<DependencyUnavailableException> {
                sequenceAdapter().confirm(sequenceRequest())
            }
            server.removeContext(SEQUENCE_PATH)
            requests.clear()
        }
    }

    @Test
    fun rejectsMalformedPositiveCommittedSequenceFields() {
        listOf("\"0\"", "\"-1\"", "\"+1\"", "\" 42\"", "\"1e2\"", "\"9223372036854775808\"", "42")
            .forEach { sequence ->
                respond(
                    SEQUENCE_PATH,
                    200,
                    """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","sequence":$sequence,"committed":true}""",
                )
                assertFailsWith<DependencyUnavailableException>(sequence) {
                    sequenceAdapter().confirm(sequenceRequest())
                }
                server.removeContext(SEQUENCE_PATH)
                requests.clear()
            }
    }

    @Test
    fun rejectsInvalidServersAccessVersionAndTextChannelFields() {
        val invalidBodies =
            listOf(
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":0,"text_channel":true}""",
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":-1,"text_channel":true}""",
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":"7","text_channel":true}""",
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel":false}""",
                """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel":"true"}""",
            )

        invalidBodies.forEach { body ->
            respond(ACCESS_PATH, 200, body)
            assertFailsWith<DependencyUnavailableException> {
                accessAdapter().decide(accessRequest())
            }
            server.removeContext(ACCESS_PATH)
            requests.clear()
        }
    }

    private fun assertSafeFailures(path: String, invoke: () -> Any, malformed: String) {
        respond(path, 200, malformed)
        val malformedFailure = assertFailsWith<DependencyUnavailableException> { invoke() }
        assertEquals("Dependency unavailable", malformedFailure.message)

        server.removeContext(path)
        requests.clear()
        respond(path, 418, "secret upstream diagnostic")
        val statusFailure = assertFailsWith<DependencyUnavailableException> { invoke() }
        assertEquals("Dependency unavailable", statusFailure.message)

        server.removeContext(path)
        requests.clear()
        server.createContext(path) { exchange ->
            capture(exchange)
            Thread.sleep(250)
            runCatching { send(exchange, 200, "{}") }
        }
        val timeoutFailure = assertFailsWith<DependencyUnavailableException> { invoke() }
        assertEquals("Dependency unavailable", timeoutFailure.message)
    }

    private fun assertPostHeaderBodyStallTimesOut(path: String, body: String, invoke: () -> Any) {
        val stalled = respondWithStalledBody(path, body)
        Executors.newSingleThreadExecutor().use { caller ->
            val started = System.nanoTime()
            val result =
                caller.submit(
                    Callable { assertFailsWith<DependencyUnavailableException> { invoke() } }
                )

            try {
                assertTrue(
                    stalled.firstBodyByteSent.await(1, TimeUnit.SECONDS),
                    "Provider did not send response headers and the first body byte",
                )
                val failure = result.get(STALLED_FAILURE_DEADLINE.toMillis(), TimeUnit.MILLISECONDS)
                val elapsed = Duration.ofNanos(System.nanoTime() - started)

                assertEquals("Dependency unavailable", failure.message)
                assertTrue(
                    elapsed >= STALLED_RESPONSE_TIMEOUT.dividedBy(2),
                    "Response failed before the configured timeout: $elapsed",
                )
                assertTrue(
                    elapsed < STALLED_BODY_COMPLETION_DELAY,
                    "Response waited for the stalled body to complete: $elapsed",
                )
            } finally {
                stalled.releaseBody.countDown()
                result.cancel(true)
            }
        }
    }

    private fun accessRequest() = ChannelAccessRequest(USER_ID, SERVER_ID, CHANNEL_ID)

    private fun sequenceRequest() = CommittedChannelSequenceRequest(SERVER_ID, CHANNEL_ID, 42)

    private fun accessAdapter(
        requestAuthenticator: InternalRequestAuthenticator = authenticator(),
        responseTimeout: Duration = TIMEOUT,
    ) =
        HttpChannelAccessDecisionAdapter(
            endpoint(ACCESS_PATH),
            HttpClient.newBuilder().connectTimeout(TIMEOUT).build(),
            responseTimeout,
            requestAuthenticator,
            objectMapper(),
            guard(),
        )

    private fun sequenceAdapter(responseTimeout: Duration = TIMEOUT) =
        HttpCommittedChannelSequenceAdapter(
            endpoint(SEQUENCE_PATH),
            HttpClient.newBuilder().connectTimeout(TIMEOUT).build(),
            responseTimeout,
            authenticator(),
            objectMapper(),
            guard(),
        )

    /** A fresh breaker per adapter keeps one case's failures out of the next case. */
    private fun guard() =
        ProviderCallGuard(
            ProviderCircuitBreaker("Fixture", 5, Duration.ofSeconds(10)),
            ProviderRetryPolicy(3, Duration.ofMillis(10), Duration.ofMillis(40)),
        )

    private fun authenticator() = InternalRequestAuthenticator { request ->
        request.header(SERVICE_AUTH_HEADER, SERVICE_CREDENTIAL)
    }

    private fun objectMapper(): ObjectMapper {
        val builder = JsonMapper.builder()
        JacksonConfiguration().strictJsonMapperCustomizer().customize(builder)
        return builder.build()
    }

    private fun endpoint(path: String): URI =
        URI.create("http://127.0.0.1:${server.address.port}$path")

    private fun respond(
        path: String,
        status: Int,
        body: String,
        contentType: String? = "application/json",
    ) {
        server.createContext(path) { exchange ->
            capture(exchange)
            send(exchange, status, body, contentType)
        }
    }

    private fun respondBytes(
        path: String,
        status: Int,
        body: ByteArray,
        contentType: String? = "application/json",
    ) {
        server.createContext(path) { exchange ->
            capture(exchange)
            sendBytes(exchange, status, body, contentType)
        }
    }

    private fun respondChunked(
        path: String,
        status: Int,
        body: ByteArray,
        contentType: String? = "application/json",
    ) {
        server.createContext(path) { exchange ->
            capture(exchange)
            contentType?.let { exchange.responseHeaders.add("Content-Type", it) }
            exchange.sendResponseHeaders(status, 0)
            exchange.responseBody.use { output ->
                body.asList().chunked(1024).forEach { chunk ->
                    output.write(chunk.toByteArray())
                    output.flush()
                }
            }
        }
    }

    private fun respondWithStalledBody(path: String, body: String): StalledResponse {
        val stalled = StalledResponse()
        stalledResponses += stalled
        server.createContext(path) { exchange ->
            capture(exchange)
            val bytes = body.toByteArray(StandardCharsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, bytes.size.toLong())
            exchange.responseBody.use { output ->
                output.write(bytes, 0, 1)
                output.flush()
                stalled.firstBodyByteSent.countDown()
                stalled.releaseBody.await(
                    STALLED_BODY_COMPLETION_DELAY.toMillis(),
                    TimeUnit.MILLISECONDS,
                )
                runCatching {
                    output.write(bytes, 1, bytes.size - 1)
                    output.flush()
                }
            }
        }
        return stalled
    }

    private fun respondOnlyToAuthenticatedRequests(path: String, body: String) {
        server.createContext(path) { exchange ->
            capture(exchange)
            if (exchange.requestHeaders.getFirst(SERVICE_AUTH_HEADER) == SERVICE_CREDENTIAL) {
                send(exchange, 200, body)
            } else {
                send(exchange, 401, "{}")
            }
        }
    }

    private fun capture(exchange: HttpExchange) {
        requests +=
            CapturedRequest(
                exchange.requestMethod,
                exchange.requestURI.path,
                exchange.requestHeaders.getFirst("Content-Type"),
                exchange.requestHeaders.getFirst(SERVICE_AUTH_HEADER),
                exchange.requestBody.readAllBytes().toString(StandardCharsets.UTF_8),
                authorization = exchange.requestHeaders.getFirst("Authorization"),
                userIdHeader = exchange.requestHeaders.getFirst("X-Discordia-User-Id"),
                sessionIdHeader = exchange.requestHeaders.getFirst("X-Discordia-Session-Id"),
                securityVersionHeader =
                    exchange.requestHeaders.getFirst("X-Discordia-Security-Version"),
            )
    }

    private fun send(
        exchange: HttpExchange,
        status: Int,
        body: String,
        contentType: String? = "application/json",
    ) {
        sendBytes(exchange, status, body.toByteArray(StandardCharsets.UTF_8), contentType)
    }

    private fun sendBytes(
        exchange: HttpExchange,
        status: Int,
        bytes: ByteArray,
        contentType: String?,
    ) {
        contentType?.let { exchange.responseHeaders.add("Content-Type", it) }
        exchange.sendResponseHeaders(status, bytes.size.toLong())
        exchange.responseBody.use { it.write(bytes) }
    }

    private fun validAccessResponse(): String =
        """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel":true}"""

    private fun validSequenceResponse(): String =
        """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","sequence":"42","committed":true}"""

    private fun paddedAccessResponse(size: Int): String {
        val prefix = validAccessResponse().dropLast(1) + ",\"padding\":\""
        val suffix = "\"}"
        require(prefix.length + suffix.length <= size)
        return prefix + "x".repeat(size - prefix.length - suffix.length) + suffix
    }

    private data class CapturedRequest(
        val method: String,
        val path: String,
        val contentType: String?,
        val serviceCredential: String?,
        val body: String,
        val authorization: String? = null,
        val userIdHeader: String? = null,
        val sessionIdHeader: String? = null,
        val securityVersionHeader: String? = null,
    )

    private data class StalledResponse(
        val firstBodyByteSent: CountDownLatch = CountDownLatch(1),
        val releaseBody: CountDownLatch = CountDownLatch(1),
    )

    companion object {
        private const val ACCESS_PATH = "/fixtures/servers/channel-access"
        private const val SEQUENCE_PATH = "/fixtures/communications/committed-sequence"
        private const val SERVICE_AUTH_HEADER = "X-Test-Service-Authorization"
        private const val SERVICE_CREDENTIAL = "test-credential"
        private const val MAX_RESPONSE_BYTES = 16 * 1024
        private val TIMEOUT = Duration.ofMillis(100)
        private val STALLED_RESPONSE_TIMEOUT = Duration.ofMillis(250)
        private val STALLED_FAILURE_DEADLINE = Duration.ofSeconds(1)
        private val STALLED_BODY_COMPLETION_DELAY = Duration.ofSeconds(2)
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val OTHER_SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000012")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val OTHER_CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000014")
    }
}
