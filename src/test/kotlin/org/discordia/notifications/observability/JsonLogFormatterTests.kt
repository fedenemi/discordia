package org.discordia.notifications.observability

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.Logger
import ch.qos.logback.classic.spi.LoggingEvent
import java.time.Instant
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test
import org.slf4j.LoggerFactory
import org.slf4j.event.KeyValuePair
import tools.jackson.databind.json.JsonMapper

class JsonLogFormatterTests {
    private val formatter = JsonLogFormatter()
    private val logger = LoggerFactory.getLogger("org.discordia.notifications.Fixture") as Logger

    @Test
    fun anEventIsOneJsonLineWithTheSharedMemberNamesInOrder() {
        val line = formatter.format(event(Level.INFO, "Channel read position stored: outcome={}"))

        assertTrue(line.endsWith("\n"))
        assertEquals(1, line.trim().lines().size)
        val json = JsonMapper.builder().build().readTree(line)
        assertEquals(
            listOf("timestamp", "level", "logger", "message", "service"),
            json.propertyNames().toList(),
        )
        assertEquals("2026-12-04T09:00:50.007Z", json["timestamp"].asString())
        assertEquals("INFO", json["level"].asString())
        assertEquals("org.discordia.notifications.Fixture", json["logger"].asString())
        assertEquals("Channel read position stored: outcome=ADVANCED", json["message"].asString())
        assertEquals("notifications", json["service"].asString())
    }

    @Test
    fun boundRequestAndTraceIdsFollowTheFixedMembers() {
        val event = event(Level.ERROR, "failed {}")
        event.mdcPropertyMap =
            mapOf(
                "request_id" to "req-12345678",
                "traceId" to "0af7651916cd43dd8448eb211c80319c",
                "spanId" to "b7ad6b7169203331",
                "unrelated" to "not-written",
            )

        val json = JsonMapper.builder().build().readTree(formatter.format(event))

        assertEquals(
            listOf(
                "timestamp",
                "level",
                "logger",
                "message",
                "service",
                "request_id",
                "trace_id",
                "span_id",
            ),
            json.propertyNames().toList(),
        )
        assertEquals("ERROR", json["level"].asString())
        assertEquals("req-12345678", json["request_id"].asString())
        assertEquals("0af7651916cd43dd8448eb211c80319c", json["trace_id"].asString())
        assertEquals("b7ad6b7169203331", json["span_id"].asString())
    }

    @Test
    fun theWarningLevelUsesTheNameThePythonServicesWrite() {
        val json = JsonMapper.builder().build().readTree(formatter.format(event(Level.WARN, "w{}")))

        assertEquals("WARNING", json["level"].asString())
    }

    @Test
    fun structuredFieldsAreMembersButCannotReplaceAFixedMember() {
        val event = event(Level.INFO, "HTTP request completed{}")
        event.addKeyValuePair(KeyValuePair("status", 204))
        event.addKeyValuePair(KeyValuePair("route", "/api/v1/notifications/read-all"))
        event.addKeyValuePair(KeyValuePair("service", "spoofed"))

        val json = JsonMapper.builder().build().readTree(formatter.format(event))

        assertEquals(204, json["status"].asInt())
        assertEquals("/api/v1/notifications/read-all", json["route"].asString())
        assertEquals("notifications", json["service"].asString())
    }

    @Test
    fun anExceptionIsWrittenWithItsStackTraceInTheExceptionMember() {
        val event =
            LoggingEvent(
                "fqcn",
                logger,
                Level.ERROR,
                "delivery failed",
                IllegalStateException("broker closed"),
                null,
            )

        val line = formatter.format(event)
        val json = JsonMapper.builder().build().readTree(line)

        assertEquals(1, line.trim().lines().size)
        val exception = json["exception"].asString()
        assertTrue(exception.startsWith("java.lang.IllegalStateException: broker closed"))
        assertTrue(exception.contains("JsonLogFormatterTests"))
        assertFalse(json.has("request_id"))
    }

    private fun event(level: Level, message: String): LoggingEvent =
        LoggingEvent("fqcn", logger, level, message, null, arrayOf<Any>("ADVANCED")).also {
            it.instant = Instant.parse("2026-12-04T09:00:50.007123Z")
        }
}
