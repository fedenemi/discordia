package org.discordia.notifications.contract

import tools.jackson.core.JsonGenerator
import tools.jackson.core.JsonParser
import tools.jackson.core.JsonToken
import tools.jackson.databind.DeserializationContext
import tools.jackson.databind.SerializationContext
import tools.jackson.databind.ValueDeserializer
import tools.jackson.databind.ValueSerializer

/** Serializes positive [Long] values as decimal JSON strings to preserve integer precision. */
class DecimalStringLongSerializer : ValueSerializer<Long>() {
    /**
     * Writes [value] as a base-10 string.
     *
     * @throws IllegalArgumentException if [value] is not positive.
     */
    override fun serialize(value: Long, generator: JsonGenerator, context: SerializationContext) {
        require(value > 0) { "Decimal sequence must be positive" }
        generator.writeString(value.toString())
    }
}

/** Deserializes canonical, positive decimal JSON strings into [Long] values. */
class DecimalStringLongDeserializer : ValueDeserializer<Long>() {
    /**
     * Reads a digits-only string within the positive signed 64-bit range.
     *
     * @return the parsed positive sequence.
     * @throws tools.jackson.databind.DatabindException if the token or value is invalid.
     */
    override fun deserialize(parser: JsonParser, context: DeserializationContext): Long {
        if (parser.currentToken() != JsonToken.VALUE_STRING) {
            return context.reportInputMismatch(
                Long::class.java,
                "Expected a positive decimal sequence string",
            )
        }

        val text = parser.string
        if (!DECIMAL_PATTERN.matches(text)) {
            throw context.weirdStringException(
                text,
                Long::class.java,
                "Expected a positive digits-only decimal sequence",
            )
        }

        val value = text.toLongOrNull()
        if (value == null || value <= 0) {
            throw context.weirdStringException(
                text,
                Long::class.java,
                "Sequence is outside the positive signed 64-bit range",
            )
        }
        return value
    }

    private companion object {
        /** Accepts only nonempty ASCII decimal digits. */
        val DECIMAL_PATTERN = Regex("[0-9]+")
    }
}
