package org.discordia.notifications.observability

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.core.read.ListAppender
import jakarta.servlet.FilterChain
import jakarta.servlet.ServletException
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.slf4j.LoggerFactory
import org.slf4j.MDC
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse
import org.springframework.web.servlet.HandlerMapping

class RequestCorrelationFilterTests {
    private val filter = RequestCorrelationFilter()
    private val logger = LoggerFactory.getLogger(RequestCorrelationFilter::class.java) as Logger
    private val appender = ListAppender<ILoggingEvent>()
    private var levelBefore: Level? = null

    @BeforeEach
    fun captureLogs() {
        levelBefore = logger.level
        logger.level = Level.DEBUG
        appender.start()
        logger.addAppender(appender)
    }

    @AfterEach
    fun releaseLogs() {
        logger.detachAppender(appender)
        logger.level = levelBefore
        MDC.clear()
    }

    @Test
    fun aSaneGatewayIdIsBoundForTheRequestReturnedAndClearedAfterwards() {
        val response = MockHttpServletResponse()
        var boundDuringRequest: String? = null

        filter.doFilter(request("gw-0123456789abcdef"), response) { _, _ ->
            boundDuringRequest = RequestCorrelation.current()
        }

        assertEquals("gw-0123456789abcdef", boundDuringRequest)
        assertEquals("gw-0123456789abcdef", response.getHeader("X-Request-ID"))
        assertNull(RequestCorrelation.current())
    }

    @Test
    fun aMissingOrUnsafeIdIsReplacedByARandomUuid() {
        val unsafe =
            listOf(null, "", "short", "has space 12345", "line\nbreak-12345", "x".repeat(129))

        val generated = unsafe.map { candidate ->
            val response = MockHttpServletResponse()
            filter.doFilter(request(candidate), response) { _, _ -> }
            response.getHeader("X-Request-ID")!!
        }

        generated.forEach { id ->
            val uuid = UUID.fromString(id)
            assertEquals(4, uuid.version())
            assertEquals(id, uuid.toString())
        }
        assertEquals(generated.size, generated.toSet().size)
    }

    @Test
    fun boundaryLengthsOfTheTokenPatternAreAccepted() {
        listOf("a".repeat(8), "A1._-".repeat(25) + "abc").forEach { candidate ->
            assertTrue(RequestCorrelation.isValid(candidate), candidate)
        }
        assertEquals(false, RequestCorrelation.isValid("a".repeat(7)))
    }

    @Test
    fun theCompletionLineCarriesTheIdTheRouteTemplateAndTheStatusButNotTheRawPath() {
        val request = request("gw-0123456789abcdef", "/api/v1/notifications/servers/42/unread")
        request.queryString = "cursor=private"
        request.setAttribute(
            HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE,
            "/api/v1/notifications/servers/{server_id}/unread",
        )
        val response = MockHttpServletResponse()

        filter.doFilter(request, response) { _, _ -> response.status = 204 }

        val event = appender.list.single()
        assertEquals(Level.INFO, event.level)
        assertEquals("HTTP request completed", event.formattedMessage)
        assertEquals("gw-0123456789abcdef", event.mdcPropertyMap["request_id"])
        val fields = event.keyValuePairs.associate { it.key to it.value }
        assertEquals("GET", fields["method"])
        assertEquals("/api/v1/notifications/servers/{server_id}/unread", fields["route"])
        assertEquals(204, fields["status"])
        assertTrue(fields["duration_ms"] is Long)
        assertEquals(setOf("method", "route", "status", "duration_ms"), fields.keys)
    }

    @Test
    fun serverFailuresAreErrorsProbesAreDebugAndUnknownPathsAreUnmatched() {
        val failing = FilterChain { _, _ -> throw ServletException("handler failed") }
        assertFailsWith<ServletException> {
            filter.doFilter(request(null, "/api/v1/x"), MockHttpServletResponse(), failing)
        }
        val unavailable = MockHttpServletResponse()
        filter.doFilter(request(null, "/api/v1/y"), unavailable) { _, _ ->
            unavailable.status = 503
        }
        val probe = request(null, "/readyz")
        probe.setAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE, "/readyz")
        val probeResponse = MockHttpServletResponse()
        filter.doFilter(probe, probeResponse) { _, _ -> probeResponse.status = 503 }

        val (thrown, answered, probed) = appender.list
        assertEquals(Level.ERROR, thrown.level)
        assertEquals(500, thrown.keyValuePairs.single { it.key == "status" }.value)
        assertEquals("unmatched", thrown.keyValuePairs.single { it.key == "route" }.value)
        assertEquals(Level.ERROR, answered.level)
        assertEquals(Level.DEBUG, probed.level)
        assertNull(RequestCorrelation.current())
    }

    @Test
    fun bindingRestoresAnIdThatWasAlreadyBound() {
        val restored =
            RequestCorrelation.bound("outer-12345678") {
                RequestCorrelation.bound("inner-12345678") {
                    assertEquals("inner-12345678", RequestCorrelation.current())
                }
                RequestCorrelation.current()
            }

        assertEquals("outer-12345678", restored)
        assertNull(RequestCorrelation.current())
        assertNotEquals(RequestCorrelation.accepted(null), RequestCorrelation.accepted(null))
    }

    private fun request(requestId: String?, path: String = "/api/v1/notifications/history") =
        MockHttpServletRequest("GET", path).also { request ->
            requestId?.let { request.addHeader("X-Request-ID", it) }
        }
}
