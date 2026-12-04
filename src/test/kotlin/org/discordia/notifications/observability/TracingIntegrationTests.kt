package org.discordia.notifications.observability

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import com.sun.net.httpserver.HttpServer
import io.micrometer.java11.instrument.binder.jdk.MicrometerHttpClient
import io.micrometer.tracing.Tracer
import io.opentelemetry.sdk.logs.export.LogRecordExporter
import io.opentelemetry.sdk.trace.SdkTracerProvider
import io.opentelemetry.sdk.trace.export.SpanExporter
import java.net.InetSocketAddress
import java.net.http.HttpClient
import java.nio.charset.StandardCharsets
import java.util.concurrent.CopyOnWriteArrayList
import javax.sql.DataSource
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.discordia.notifications.CHANNEL
import org.discordia.notifications.MEMBERSHIP
import org.discordia.notifications.SERVER
import org.discordia.notifications.USER
import org.discordia.notifications.UnreadPublicationDatabase
import org.discordia.notifications.application.ChannelAccessDecision
import org.discordia.notifications.application.ChannelAccessDecisionPort
import org.discordia.notifications.application.ChannelAccessRequest
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.slf4j.LoggerFactory
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.aop.support.AopUtils
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.context.ApplicationContext
import org.springframework.context.annotation.Import
import org.springframework.http.MediaType
import org.springframework.test.annotation.DirtiesContext
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.test.util.ReflectionTestUtils
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put

/** Loopback stand-in for an OTLP collector or a provider service; it records what it receives. */
internal class RecordingHttpServer(private val answers: Map<String, String> = emptyMap()) :
    AutoCloseable {
    data class Received(val path: String, val headers: Map<String, String>, val body: String)

    val received = CopyOnWriteArrayList<Received>()
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)

    val baseUrl: String
        get() = "http://127.0.0.1:${server.address.port}"

    init {
        server.createContext("/") { exchange ->
            val headers =
                exchange.requestHeaders.entries.associate { it.key.lowercase() to it.value.first() }
            // ISO-8859-1 keeps every protobuf byte, so text inside a span stays searchable.
            val body = String(exchange.requestBody.readAllBytes(), StandardCharsets.ISO_8859_1)
            received += Received(exchange.requestURI.path, headers, body)
            val answer = answers[exchange.requestURI.path].orEmpty().toByteArray()
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, answer.size.toLong().takeIf { it > 0 } ?: -1)
            exchange.responseBody.use { it.write(answer) }
        }
        server.start()
    }

    override fun close() = server.stop(0)
}

private const val ACCESS_PATH = "/internal/v1/channel-access-decisions"
private const val SEQUENCE_PATH = "/internal/v1/channel-sequence-validations"
private const val GATEWAY_REQUEST_ID = "gw-0123456789abcdef"
private val TRACEPARENT = Regex("00-([0-9a-f]{32})-[0-9a-f]{16}-([0-9a-f]{2})")

private fun providers() =
    RecordingHttpServer(
        mapOf(
            ACCESS_PATH to
                """{"allowed":true,"server_id":"$SERVER","membership_id":"$MEMBERSHIP","access_version":1,"text_channel":true}""",
            SEQUENCE_PATH to
                """{"server_id":"$SERVER","channel_id":"$CHANNEL","sequence":"7","committed":true}""",
        )
    )

private fun completionLogger() =
    LoggerFactory.getLogger(RequestCorrelationFilter::class.java) as Logger

/** Captures completion lines at `INFO` whatever root level the context under test configured. */
private fun captureCompletionLines(): ListAppender<ILoggingEvent> =
    ListAppender<ILoggingEvent>().also { appender ->
        appender.start()
        completionLogger().level = Level.INFO
        completionLogger().addAppender(appender)
    }

private fun release(appender: ListAppender<ILoggingEvent>) {
    completionLogger().detachAppender(appender)
    completionLogger().level = null
}

/**
 * Without a trace endpoint the service starts no OpenTelemetry SDK, no exporter and no
 * instrumentation, while request correlation and JSON logging still work. `LOG_LEVEL` sets the root
 * level.
 */
@SpringBootTest(
    properties =
        [
            "DATABASE_HOST=localhost",
            "DATABASE_PORT=5432",
            "DATABASE_NAME=discordia_notifications_test",
            "DATABASE_USER=notifications_app",
            "DATABASE_PASSWORD=runtime-password",
            "RABBITMQ_HOST=localhost",
            "RABBITMQ_PORT=5672",
            "RABBITMQ_USER=notifications",
            "RABBITMQ_PASSWORD=rabbit-password",
            "SMTP_HOST=localhost",
            "SMTP_PORT=3025",
            "CHANNEL_READ_ENABLED=true",
            "CHANNEL_READ_SERVICE_CREDENTIAL=disposable-test-credential",
            "LOG_LEVEL=warning",
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
            "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
            "discordia.test.context=tracing-disabled",
        ]
)
@AutoConfigureMockMvc
@Import(DisabledRabbitListenersTestConfiguration::class)
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
@Timeout(60)
class TracingDisabledIntegrationTests {
    @Autowired private lateinit var context: ApplicationContext
    @Autowired private lateinit var mvc: MockMvc
    @Autowired private lateinit var channelAccess: ChannelAccessDecisionPort
    @Autowired private lateinit var rabbitTemplate: RabbitTemplate

    @Test
    fun noSdkNoExporterAndNoInstrumentationExist() {
        assertEquals("false", context.environment.getProperty(TRACING_ENABLED))
        assertEquals("WARN", context.environment.getProperty(LOG_LEVEL))
        assertEquals(Level.WARN, rootLogger().level)
        assertTrue(context.getBeansOfType(SpanExporter::class.java).isEmpty())
        assertTrue(context.getBeansOfType(SdkTracerProvider::class.java).isEmpty())
        assertTrue(context.getBeansOfType(LogRecordExporter::class.java).isEmpty())
        assertEquals(Tracer.NOOP, context.getBean(Tracer::class.java))
        assertFalse(AopUtils.isAopProxy(context.getBean(DataSource::class.java)))
        assertFalse(
            context.getBean("channelReadHttpClient", HttpClient::class.java) is MicrometerHttpClient
        )
        assertEquals(false, ReflectionTestUtils.getField(rabbitTemplate, "observationEnabled"))
    }

    @Test
    fun requestsAreCorrelatedWithoutTraceIdsOrTraceHeaders() {
        val lines = captureCompletionLines()
        try {
            val response =
                mvc.perform(get("/api/v1/unknown").header("X-Request-ID", GATEWAY_REQUEST_ID))
                    .andReturn()
                    .response
            assertEquals(GATEWAY_REQUEST_ID, response.getHeader("X-Request-ID"))

            val decision =
                RequestCorrelation.bound(GATEWAY_REQUEST_ID) {
                    channelAccess.decide(ChannelAccessRequest(USER, SERVER, CHANNEL))
                }
            assertEquals(ChannelAccessDecision.Allowed(SERVER, MEMBERSHIP, 1), decision)
        } finally {
            release(lines)
        }

        val line = JsonLogFormatter().format(lines.list.single())
        assertTrue(line.contains(""""request_id":"$GATEWAY_REQUEST_ID""""), line)
        assertFalse(line.contains("trace_id"), line)
        val outbound = providers.received.single()
        assertEquals(GATEWAY_REQUEST_ID, outbound.headers["x-request-id"])
        assertNull(outbound.headers["traceparent"])
    }

    companion object {
        private const val TRACING_ENABLED =
            ObservabilityEnvironmentPostProcessor.TRACING_ENABLED_PROPERTY
        private const val LOG_LEVEL = ObservabilityEnvironmentPostProcessor.LOG_LEVEL_PROPERTY
        private val providers = providers()

        @DynamicPropertySource
        @JvmStatic
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("SERVERS_BASE_URL") { providers.baseUrl }
        }

        private fun rootLogger() = LoggerFactory.getLogger(Logger.ROOT_LOGGER_NAME) as Logger

        /** The logging system is shared by the whole test JVM, so the default level is put back. */
        @AfterAll
        @JvmStatic
        fun stop() {
            providers.close()
            rootLogger().level = Level.INFO
        }
    }
}

/**
 * With a trace endpoint, one real mark-read request is traced through inbound HTTP, both provider
 * calls and PostgreSQL, exported with OTLP over HTTP, and its ids appear in the log line.
 *
 * The endpoint is given through the Spring Boot property that Spring Boot fills from
 * `OTEL_EXPORTER_OTLP_ENDPOINT`: a test cannot change the process environment, and the port of the
 * stand-in collector is only known at run time, so it is set as a system property before the
 * context starts.
 */
@SpringBootTest(
    properties =
        [
            "RABBITMQ_HOST=localhost",
            "RABBITMQ_PORT=5672",
            "RABBITMQ_USER=guest",
            "RABBITMQ_PASSWORD=guest",
            "SMTP_HOST=localhost",
            "SMTP_PORT=3025",
            "CHANNEL_READ_ENABLED=true",
            "CHANNEL_UNREAD_ENABLED=true",
            "UNREAD_LIVE_ENABLED=false",
            "CHANNEL_READ_SERVICE_CREDENTIAL=disposable-test-credential",
            "OTEL_SERVICE_NAME=discordia-notifications-fixture",
            "management.opentelemetry.tracing.export.schedule-delay=100ms",
            "management.opentelemetry.tracing.export.otlp.headers.x-collector-key=fixture-value",
            "management.opentelemetry.logging.export.otlp.endpoint=http://127.0.0.1:9/v1/logs",
            "discordia.test.context=tracing-enabled",
        ]
)
@AutoConfigureMockMvc
@Import(DisabledRabbitListenersTestConfiguration::class)
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
@Timeout(120)
class TracingEnabledIntegrationTests {
    @Autowired private lateinit var context: ApplicationContext
    @Autowired private lateinit var mvc: MockMvc
    @Autowired private lateinit var rabbitTemplate: RabbitTemplate

    @Test
    fun theSdkOneTraceExporterAndEveryInstrumentationExist() {
        assertEquals("true", context.environment.getProperty(TRACING_ENABLED))
        assertEquals(1, context.getBeansOfType(SpanExporter::class.java).size)
        assertEquals(1, context.getBeansOfType(SdkTracerProvider::class.java).size)
        assertTrue(context.getBeansOfType(LogRecordExporter::class.java).isEmpty())
        assertTrue(AopUtils.isAopProxy(context.getBean(DataSource::class.java)))
        assertTrue(
            context.getBean("channelReadHttpClient", HttpClient::class.java) is MicrometerHttpClient
        )
        assertEquals(true, ReflectionTestUtils.getField(rabbitTemplate, "observationEnabled"))
    }

    @Test
    fun oneRequestIsTracedAcrossHttpProvidersAndDatabaseAndExported() {
        val lines = captureCompletionLines()
        val response =
            try {
                mvc.perform(
                        put("/api/v1/notifications/servers/$SERVER/channels/$CHANNEL/read-progress")
                            .header("X-Discordia-User-Id", USER)
                            .header("X-Request-ID", GATEWAY_REQUEST_ID)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("""{"sequence":"7"}""")
                    )
                    .andReturn()
                    .response
            } finally {
                release(lines)
            }
        assertEquals(200, response.status, response.contentAsString)

        val completion = lines.list.single()
        val traceId = assertNotNull(completion.mdcPropertyMap["traceId"])
        val line = JsonLogFormatter().format(completion)
        assertTrue(line.contains(""""trace_id":"$traceId""""), line)
        assertTrue(Regex(""""span_id":"[0-9a-f]{16}"""").containsMatchIn(line), line)
        assertTrue(line.contains(""""request_id":"$GATEWAY_REQUEST_ID""""), line)

        assertEquals(listOf(ACCESS_PATH, SEQUENCE_PATH), providers.received.map { it.path })
        providers.received.forEach { outbound ->
            assertEquals(GATEWAY_REQUEST_ID, outbound.headers["x-request-id"])
            val parent = assertNotNull(TRACEPARENT.matchEntire(outbound.headers["traceparent"]!!))
            assertEquals(traceId, parent.groupValues[1], "provider call joins the request trace")
            assertEquals(1, parent.groupValues[2].toInt(16) and 1, "the trace is sampled")
        }

        val exported = awaitExport(INBOUND_SPAN, OUTBOUND_SPAN, DATABASE_SPAN)
        assertTrue(collector.received.all { it.path == "/v1/traces" })
        assertTrue(
            collector.received.all { it.headers["x-collector-key"] == "fixture-value" },
            "configured exporter headers are sent",
        )
        assertTrue(exported.contains("discordia-notifications-fixture"), "service.name")
        assertFalse(exported.contains("$USER"), "SQL parameter values are not exported")
    }

    /** Waits until the batches received so far contain every marker and returns them joined. */
    private fun awaitExport(vararg markers: String): String {
        val deadline = System.nanoTime() + 30_000_000_000
        while (System.nanoTime() < deadline) {
            val exported = collector.received.joinToString("\n") { it.body }
            if (markers.all(exported::contains)) return exported
            Thread.sleep(100)
        }
        error("Exported spans did not mention all of ${markers.toList()}")
    }

    companion object {
        private const val TRACING_ENABLED =
            ObservabilityEnvironmentPostProcessor.TRACING_ENABLED_PROPERTY
        private const val INBOUND_SPAN =
            "/api/v1/notifications/servers/{server_id}/channels/{channel_id}/read-progress"
        private const val OUTBOUND_SPAN = "HTTP POST"
        private const val DATABASE_SPAN = "INSERT INTO channel_reads"
        private const val ENDPOINT_PROPERTY =
            "management.opentelemetry.tracing.export.otlp.endpoint"
        private val collector = RecordingHttpServer()
        private val providers = providers()
        private val database = UnreadPublicationDatabase()

        @BeforeAll
        @JvmStatic
        fun start() {
            System.setProperty(ENDPOINT_PROPERTY, "${collector.baseUrl}/v1/traces")
            database.start()
            database.seedMembership()
            database.seedActivity()
        }

        @DynamicPropertySource
        @JvmStatic
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("SERVERS_BASE_URL") { providers.baseUrl }
            registry.add("COMMUNICATIONS_BASE_URL") { providers.baseUrl }
            registry.add("DATABASE_HOST") { database.postgres.host }
            registry.add("DATABASE_PORT") { database.postgres.firstMappedPort }
            registry.add("DATABASE_NAME") { database.postgres.databaseName }
            registry.add("DATABASE_USER") { database.postgres.username }
            registry.add("DATABASE_PASSWORD") { database.postgres.password }
        }

        @AfterAll
        @JvmStatic
        fun stop() {
            System.clearProperty(ENDPOINT_PROPERTY)
            collector.close()
            providers.close()
            database.close()
        }
    }
}
