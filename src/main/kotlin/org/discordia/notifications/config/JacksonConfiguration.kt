package org.discordia.notifications.config

import java.time.Instant
import java.time.format.DateTimeParseException
import java.util.UUID
import org.springframework.boot.jackson.autoconfigure.JsonMapperBuilderCustomizer
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import tools.jackson.core.JsonGenerator
import tools.jackson.core.JsonParser
import tools.jackson.core.JsonToken
import tools.jackson.core.StreamReadFeature
import tools.jackson.databind.DeserializationContext
import tools.jackson.databind.DeserializationFeature
import tools.jackson.databind.MapperFeature
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.SerializationContext
import tools.jackson.databind.ValueDeserializer
import tools.jackson.databind.ValueSerializer
import tools.jackson.databind.cfg.CoercionAction
import tools.jackson.databind.cfg.CoercionInputShape
import tools.jackson.databind.module.SimpleModule
import tools.jackson.databind.type.LogicalType

/** Configures a strict JSON boundary for all notification HTTP and event contracts. */
@Configuration(proxyBeanMethods = false)
class JacksonConfiguration {

    /**
     * Creates a mapper customizer that rejects duplicate keys, trailing tokens, null primitives,
     * scalar coercions, and noncanonical UUID or timestamp values.
     */
    @Bean
    fun strictJsonMapperCustomizer(): JsonMapperBuilderCustomizer =
        JsonMapperBuilderCustomizer { builder ->
            builder
                .propertyNamingStrategy(PropertyNamingStrategies.SNAKE_CASE)
                .disable(MapperFeature.ALLOW_COERCION_OF_SCALARS)
                .disable(DeserializationFeature.ACCEPT_SINGLE_VALUE_AS_ARRAY)
                .disable(DeserializationFeature.UNWRAP_SINGLE_VALUE_ARRAYS)
                .disable(DeserializationFeature.ACCEPT_FLOAT_AS_INT)
                .disable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                .enable(DeserializationFeature.FAIL_ON_NULL_CREATOR_PROPERTIES)
                .enable(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES)
                .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
                .withCoercionConfig(LogicalType.Integer) { coercion ->
                    coercion.setCoercion(CoercionInputShape.String, CoercionAction.Fail)
                    coercion.setCoercion(CoercionInputShape.Float, CoercionAction.Fail)
                }
                .withCoercionConfig(LogicalType.Float) { coercion ->
                    coercion.setCoercion(CoercionInputShape.String, CoercionAction.Fail)
                }
                .withCoercionConfig(LogicalType.Boolean) { coercion ->
                    coercion.setCoercion(CoercionInputShape.String, CoercionAction.Fail)
                    coercion.setCoercion(CoercionInputShape.Integer, CoercionAction.Fail)
                }
                .withCoercionConfig(LogicalType.Textual) { coercion ->
                    coercion.setCoercion(CoercionInputShape.Integer, CoercionAction.Fail)
                    coercion.setCoercion(CoercionInputShape.Float, CoercionAction.Fail)
                    coercion.setCoercion(CoercionInputShape.Boolean, CoercionAction.Fail)
                }
                .withCoercionConfig(LogicalType.Enum) { coercion ->
                    coercion.setCoercion(CoercionInputShape.Integer, CoercionAction.Fail)
                    coercion.setCoercion(CoercionInputShape.Float, CoercionAction.Fail)
                }
                .withCoercionConfig(LogicalType.DateTime) { coercion ->
                    coercion.setCoercion(CoercionInputShape.Integer, CoercionAction.Fail)
                    coercion.setCoercion(CoercionInputShape.Float, CoercionAction.Fail)
                }
                .addModule(strictValueModule())
        }

    /** Registers canonical serializers and deserializers for UUID and UTC instant values. */
    private fun strictValueModule(): SimpleModule =
        SimpleModule("notifications-strict-values")
            .addDeserializer(UUID::class.java, StrictUuidDeserializer())
            .addSerializer(UUID::class.java, StrictUuidSerializer())
            .addDeserializer(Instant::class.java, StrictInstantDeserializer())
            .addSerializer(Instant::class.java, StrictInstantSerializer())
}

/** Reads UUIDs only from canonical hyphenated JSON strings. */
private class StrictUuidDeserializer : ValueDeserializer<UUID>() {
    /**
     * Parses a canonical UUID string without accepting alternate textual representations.
     *
     * @return the parsed UUID.
     */
    override fun deserialize(parser: JsonParser, context: DeserializationContext): UUID {
        if (parser.currentToken() != JsonToken.VALUE_STRING) {
            return context.reportInputMismatch(UUID::class.java, "Expected a UUID string")
        }
        val text = parser.string
        val uuid =
            runCatching { UUID.fromString(text) }
                .getOrElse {
                    throw context.weirdStringException(text, UUID::class.java, "Invalid UUID")
                }
        if (uuid.toString() != text || !UUID_PATTERN.matches(text)) {
            throw context.weirdStringException(text, UUID::class.java, "Invalid canonical UUID")
        }
        return uuid
    }

    companion object {
        /** Canonical five-group UUID syntax, allowing either hexadecimal case. */
        private val UUID_PATTERN =
            Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
    }
}

/** Writes UUIDs in their canonical hyphenated string form. */
private class StrictUuidSerializer : ValueSerializer<UUID>() {
    /** Writes [value] as a canonical UUID JSON string. */
    override fun serialize(value: UUID, generator: JsonGenerator, context: SerializationContext) {
        generator.writeString(value.toString())
    }
}

/** Reads instants only from ISO-8601 JSON strings explicitly expressed in UTC. */
private class StrictInstantDeserializer : ValueDeserializer<Instant>() {
    /**
     * Parses an ISO-8601 timestamp ending in `Z`.
     *
     * @return the parsed UTC instant.
     */
    override fun deserialize(parser: JsonParser, context: DeserializationContext): Instant {
        if (parser.currentToken() != JsonToken.VALUE_STRING) {
            return context.reportInputMismatch(
                Instant::class.java,
                "Expected an ISO-8601 UTC string",
            )
        }
        val text = parser.string
        if (!text.endsWith("Z")) {
            throw context.weirdStringException(text, Instant::class.java, "Timestamp must be UTC")
        }
        return try {
            Instant.parse(text)
        } catch (_: DateTimeParseException) {
            throw context.weirdStringException(text, Instant::class.java, "Invalid UTC timestamp")
        }
    }
}

/** Writes instants as normalized ISO-8601 UTC JSON strings. */
private class StrictInstantSerializer : ValueSerializer<Instant>() {
    /** Writes [value] using [Instant.toString]. */
    override fun serialize(
        value: Instant,
        generator: JsonGenerator,
        context: SerializationContext,
    ) {
        generator.writeString(value.toString())
    }
}
