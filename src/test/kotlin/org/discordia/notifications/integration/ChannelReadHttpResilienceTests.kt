package org.discordia.notifications.integration

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.URI
import java.net.http.HttpClient
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import org.discordia.notifications.application.ChannelAccessDecision
import org.discordia.notifications.application.ChannelAccessRequest
import org.discordia.notifications.application.CommittedChannelSequenceDecision
import org.discordia.notifications.application.CommittedChannelSequenceRequest
import org.discordia.notifications.application.DependencyUnavailableException
import org.discordia.notifications.application.ServerUnreadVisibilityDecision
import org.discordia.notifications.application.ServerUnreadVisibilityRequest
import org.discordia.notifications.config.JacksonConfiguration
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.json.JsonMapper

/** Retry and circuit-breaker behavior of the provider adapters against a loopback provider. */
@Timeout(20)
class ChannelReadHttpResilienceTests {

    private lateinit var server: HttpServer
    private lateinit var executor: ExecutorService
    private val requests = AtomicInteger()
    private var nowNanos = 0L

    /** Answers are consumed in order; the last one repeats. */
    @Volatile private var script: List<Answer> = emptyList()

    @BeforeEach
    fun startServer() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        executor = Executors.newVirtualThreadPerTaskExecutor()
        server.executor = executor
        server.createContext(PATH) { exchange -> answer(exchange) }
        server.start()
    }

    @AfterEach
    fun stopServer() {
        server.stop(0)
        executor.shutdownNow()
        assertTrue(executor.awaitTermination(5, TimeUnit.SECONDS), "stub executor did not stop")
    }

    @Test
    fun aTransientStatusIsRetriedUntilTheProviderAnswers() {
        listOf(502, 503, 504).forEach { status ->
            requests.set(0)
            script = listOf(Answer(status, "starting"), Answer(200, ACCESS_BODY))

            assertEquals(ALLOWED, accessAdapter(guard()).decide(ACCESS_REQUEST), "status $status")
            assertEquals(2, requests.get(), "status $status")
        }
    }

    @Test
    fun communicationsReadsAreRetriedAndItsRejectionIsNot() {
        script = listOf(Answer(503, "starting"), Answer(200, SEQUENCE_BODY))
        assertEquals(
            CommittedChannelSequenceDecision.Committed(SERVER_ID, CHANNEL_ID, 42),
            sequenceAdapter(guard()).confirm(SEQUENCE_REQUEST),
        )
        assertEquals(2, requests.get())

        requests.set(0)
        script = listOf(Answer(409, """{"committed":false}"""))
        assertEquals(
            CommittedChannelSequenceDecision.Rejected,
            sequenceAdapter(guard()).confirm(SEQUENCE_REQUEST),
        )
        assertEquals(1, requests.get())
    }

    @Test
    fun aProviderThatStaysTransientFailsWithTheUnavailableOutcomeAtTheAttemptLimit() {
        script = listOf(Answer(503, "upstream-private-detail"))

        val failure =
            assertFailsWith<DependencyUnavailableException> {
                accessAdapter(guard(maxAttempts = 3)).decide(ACCESS_REQUEST)
            }

        assertEquals("Dependency unavailable", failure.message)
        assertEquals(3, requests.get())
    }

    @Test
    fun clientErrorsAndOtherServerErrorsAreSentExactlyOnce() {
        listOf(400, 401, 403, 404, 409, 418, 422, 429, 500, 501).forEach { status ->
            requests.set(0)
            script = listOf(Answer(status, "{}"), Answer(200, ACCESS_BODY))

            runCatching { accessAdapter(guard()).decide(ACCESS_REQUEST) }

            assertEquals(1, requests.get(), "status $status must not be retried")
        }
    }

    @Test
    fun anOversizedAnswerIsNotRetriedButALargeGatewayErrorPageIs() {
        listOf(false, true).forEach { chunked ->
            requests.set(0)
            script = listOf(Answer(200, oversized(), chunked = chunked), Answer(200, ACCESS_BODY))
            assertFailsWith<DependencyUnavailableException> {
                accessAdapter(guard()).decide(ACCESS_REQUEST)
            }
            assertEquals(1, requests.get(), "chunked=$chunked")
        }

        requests.set(0)
        script = listOf(Answer(503, oversized()), Answer(200, ACCESS_BODY))
        assertEquals(ALLOWED, accessAdapter(guard()).decide(ACCESS_REQUEST))
        assertEquals(2, requests.get())
    }

    @Test
    fun aRefusedConnectionIsRetriedUpToTheAttemptLimit() {
        val closedPort = ServerSocket(0).use { it.localPort }
        val attempts = AtomicInteger()
        val adapter =
            HttpChannelAccessDecisionAdapter(
                URI.create("http://127.0.0.1:$closedPort$PATH"),
                client(),
                Duration.ofSeconds(5),
                InternalRequestAuthenticator { attempts.incrementAndGet() },
                objectMapper(),
                guard(maxAttempts = 3),
            )

        val failure =
            assertFailsWith<DependencyUnavailableException> { adapter.decide(ACCESS_REQUEST) }

        assertEquals("Dependency unavailable", failure.message)
        assertEquals(3, attempts.get())
    }

    @Test
    fun aTimedOutVisibilityPageIsRetriedInsideTheUnreadDeadline() {
        script = listOf(Answer(200, PAGE_BODY, delayMillis = 1_500), Answer(200, PAGE_BODY))
        val adapter =
            visibilityAdapter(
                guard(),
                responseTimeout = Duration.ofMillis(200),
                unreadDeadline = Duration.ofSeconds(10),
            )

        val decision = adapter.visibleTextChannels(VISIBILITY_REQUEST)

        assertEquals(
            ServerUnreadVisibilityDecision.Allowed(SERVER_ID, MEMBERSHIP_ID, 7, listOf(CHANNEL_ID)),
            decision,
        )
        assertEquals(2, requests.get())
    }

    @Test
    fun retriesStopAtTheUnreadDeadlineLongBeforeTheAttemptLimit() {
        script = listOf(Answer(200, PAGE_BODY, delayMillis = 5_000))
        val adapter =
            visibilityAdapter(
                guard(maxAttempts = 10),
                responseTimeout = Duration.ofMillis(200),
                unreadDeadline = Duration.ofMillis(500),
            )
        val started = System.nanoTime()

        val failure =
            assertFailsWith<DependencyUnavailableException> {
                adapter.visibleTextChannels(VISIBILITY_REQUEST)
            }

        val elapsed = Duration.ofNanos(System.nanoTime() - started)
        assertEquals("Dependency unavailable", failure.message)
        assertTrue(requests.get() in 2..4, "attempts within the deadline: ${requests.get()}")
        assertTrue(elapsed < Duration.ofSeconds(3), "deadline was not respected: $elapsed")
    }

    @Test
    fun oneProviderBreakerFailsFastForEveryAdapterAndClosesAfterOneAnsweredTrial() {
        val breaker = ProviderCircuitBreaker("Servers", 3, OPEN_DURATION) { nowNanos }
        val guard = ProviderCallGuard(breaker, ProviderRetryPolicy(1, BACKOFF, BACKOFF))
        script = listOf(Answer(503, "starting"))
        val visibility = visibilityAdapter(guard)
        repeat(3) {
            assertFailsWith<DependencyUnavailableException> {
                visibility.visibleTextChannels(VISIBILITY_REQUEST)
            }
        }
        assertEquals(ProviderCircuitBreaker.State.OPEN, breaker.state)
        assertEquals(3, requests.get())

        script = listOf(Answer(200, ACCESS_BODY))
        val rejected =
            assertFailsWith<DependencyUnavailableException> {
                accessAdapter(guard).decide(ACCESS_REQUEST)
            }
        assertEquals("Dependency unavailable", rejected.message)
        assertEquals(3, requests.get(), "an open breaker must not contact the provider")

        nowNanos += OPEN_DURATION.toNanos()
        assertEquals(ALLOWED, accessAdapter(guard).decide(ACCESS_REQUEST))
        assertEquals(ProviderCircuitBreaker.State.CLOSED, breaker.state)
        assertEquals(4, requests.get())
    }

    private fun answer(exchange: HttpExchange) {
        exchange.requestBody.readAllBytes()
        val index = requests.getAndIncrement()
        val answer = script[minOf(index, script.lastIndex)]
        runCatching {
            if (answer.delayMillis > 0) Thread.sleep(answer.delayMillis)
            val bytes = answer.body.toByteArray(StandardCharsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(
                answer.status,
                if (answer.chunked) 0 else bytes.size.toLong(),
            )
            exchange.responseBody.use { it.write(bytes) }
        }
    }

    private fun accessAdapter(guard: ProviderCallGuard) =
        HttpChannelAccessDecisionAdapter(
            endpoint(),
            client(),
            Duration.ofSeconds(5),
            AUTHENTICATOR,
            objectMapper(),
            guard,
        )

    private fun sequenceAdapter(guard: ProviderCallGuard) =
        HttpCommittedChannelSequenceAdapter(
            endpoint(),
            client(),
            Duration.ofSeconds(5),
            AUTHENTICATOR,
            objectMapper(),
            guard,
        )

    private fun visibilityAdapter(
        guard: ProviderCallGuard,
        responseTimeout: Duration = Duration.ofSeconds(5),
        unreadDeadline: Duration = Duration.ofSeconds(10),
    ) =
        HttpServerUnreadVisibilityAdapter(
            endpoint(),
            client(),
            responseTimeout,
            unreadDeadline,
            AUTHENTICATOR,
            objectMapper(),
            guard,
        )

    private fun guard(maxAttempts: Int = 3) =
        ProviderCallGuard(
            ProviderCircuitBreaker("Fixture", 100, OPEN_DURATION),
            ProviderRetryPolicy(maxAttempts, BACKOFF, BACKOFF.multipliedBy(4)),
        )

    private fun client(): HttpClient =
        HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build()

    private fun endpoint(): URI = URI.create("http://127.0.0.1:${server.address.port}$PATH")

    private fun objectMapper(): ObjectMapper {
        val builder = JsonMapper.builder()
        JacksonConfiguration().strictJsonMapperCustomizer().customize(builder)
        return builder.build()
    }

    private fun oversized(): String = "x".repeat(MAX_RESPONSE_BYTES + 1)

    private data class Answer(
        val status: Int,
        val body: String,
        val delayMillis: Long = 0,
        val chunked: Boolean = false,
    )

    private companion object {
        private const val PATH = "/fixtures/provider"
        private const val MAX_RESPONSE_BYTES = 16 * 1024
        private val BACKOFF = Duration.ofMillis(10)
        private val OPEN_DURATION = Duration.ofSeconds(10)
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val MEMBERSHIP_ID = UUID.fromString("00000000-0000-0000-0000-000000000003")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private val ALLOWED = ChannelAccessDecision.Allowed(SERVER_ID, MEMBERSHIP_ID, 7)
        private val ACCESS_REQUEST = ChannelAccessRequest(USER_ID, SERVER_ID, CHANNEL_ID)
        private val SEQUENCE_REQUEST = CommittedChannelSequenceRequest(SERVER_ID, CHANNEL_ID, 42)
        private val VISIBILITY_REQUEST = ServerUnreadVisibilityRequest(USER_ID, SERVER_ID)
        private val AUTHENTICATOR = InternalRequestAuthenticator { _ -> }
        private val ACCESS_BODY =
            """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel":true}"""
        private val SEQUENCE_BODY =
            """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","sequence":"42","committed":true}"""
        private val PAGE_BODY =
            """{"allowed":true,"server_id":"$SERVER_ID","membership_id":"$MEMBERSHIP_ID","access_version":7,"text_channel_ids":["$CHANNEL_ID"],"next_cursor":null}"""
    }
}
