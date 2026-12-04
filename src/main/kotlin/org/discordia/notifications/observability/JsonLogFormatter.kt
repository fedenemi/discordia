package org.discordia.notifications.observability

import ch.qos.logback.classic.Level
import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.classic.spi.ThrowableProxyUtil
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import org.slf4j.event.KeyValuePair
import org.springframework.boot.json.JsonWriter
import org.springframework.boot.logging.structured.StructuredLogFormatter

/**
 * Writes every log event as one JSON object per line with the member names all Discordia backend
 * services share: `timestamp`, `level`, `logger`, `message`, `service`, then `request_id`,
 * `trace_id` and `span_id` when bound, any structured fields of the event, and `exception`.
 *
 * `logging.structured.format.console` in `application.yaml` selects this class, so application and
 * framework events use the same format.
 */
class JsonLogFormatter : StructuredLogFormatter<ILoggingEvent> {
    private val writer: JsonWriter<ILoggingEvent> =
        JsonWriter.of<ILoggingEvent> { members ->
                members.field("timestamp") { TIMESTAMP.format(it.instant) }
                members.field("level") { levelName(it.level) }
                members.field("logger") { it.loggerName }
                members.field("message") { it.formattedMessage }
                members.add("service", SERVICE)
                members.field("request_id") { it.mdcPropertyMap[RequestCorrelation.MDC_KEY] }
                members.field("trace_id") { it.mdcPropertyMap[TRACE_ID_MDC_KEY] }
                members.field("span_id") { it.mdcPropertyMap[SPAN_ID_MDC_KEY] }
                members.from(JsonWriter.Extractor(::structuredFields)).whenNotEmpty().usingPairs<
                    String,
                    Any,
                > { pairs, emit ->
                    pairs.forEach { emit.accept(it.key, it.value ?: "null") }
                }
                members.field("exception") { it.throwableProxy?.let(ThrowableProxyUtil::asString) }
            }
            .withNewLineAtEnd()

    override fun format(event: ILoggingEvent): String = writer.writeToString(event)

    /** Fields added with SLF4J's `addKeyValue`; a field cannot replace a fixed member. */
    private fun structuredFields(event: ILoggingEvent): List<KeyValuePair> =
        event.keyValuePairs.orEmpty().filter { it.key !in FIXED_MEMBERS }

    /** Python's name for the warning level, so one level filter works across all services. */
    private fun levelName(level: Level): String =
        if (level == Level.WARN) "WARNING" else level.toString()

    /**
     * Adds a member that is left out when the event has no value for it. `add(name, value)` would
     * write the extractor itself, so the value is always taken through `as`.
     */
    private fun JsonWriter.Members<ILoggingEvent>.field(
        name: String,
        extract: (ILoggingEvent) -> String?,
    ) {
        add(name).`as`(JsonWriter.Extractor<ILoggingEvent, String> { extract(it) }).whenNotNull()
    }

    private companion object {
        private const val SERVICE = "notifications"

        /** Keys Micrometer Tracing writes to the logging context while a span is active. */
        private const val TRACE_ID_MDC_KEY = "traceId"
        private const val SPAN_ID_MDC_KEY = "spanId"
        private val TIMESTAMP: DateTimeFormatter =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
        private val FIXED_MEMBERS =
            setOf(
                "timestamp",
                "level",
                "logger",
                "message",
                "service",
                "request_id",
                "trace_id",
                "span_id",
                "exception",
            )
    }
}
