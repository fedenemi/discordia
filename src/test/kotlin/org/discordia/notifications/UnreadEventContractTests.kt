package org.discordia.notifications

import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertTrue
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.MessageCreatedPayload
import org.discordia.notifications.contract.UnreadEventCodec
import org.junit.jupiter.api.Test
import tools.jackson.databind.json.JsonMapper

/** Producer-only DIS-272 fixtures. No WebSocket or client delivery behavior belongs here. */
class UnreadEventContractTests {
    private val mapper =
        JsonMapper.builder()
            .findAndAddModules()
            .also { JacksonConfiguration().strictJsonMapperCustomizer().customize(it) }
            .build()
    private val codec = UnreadEventCodec(mapper)

    @Test
    fun allFiveCanonicalChangesRoundTripWithoutExtraOrNullFields() {
        CHANGES.forEach { name ->
            val bytes = fixture("valid/internal-$name.json")
            val decoded = codec.decodeChanged(bytes)
            val encoded = codec.encodeChanged(decoded)
            assertEquals(mapper.readTree(bytes), mapper.readTree(encoded), name)
            assertTrue(encoded.size <= 4096)
            val tree = mapper.readTree(encoded)
            assertEquals(
                setOf("id", "type", "occurred_at", "payload"),
                tree.propertyNames().toSet(),
            )
            assertEquals("notifications.unread.changed.v1", decoded.type)
            assertEquals(decoded.id.toString(), tree["id"].stringValue())
            assertTrue(tree["payload"]["scope_revision"].isString)
            assertTrue(tree["occurred_at"].stringValue().matches(MILLISECOND_UTC))
            assertTrue(tree["payload"].size() <= 7)
        }
    }

    @Test
    fun checkpointMatchesCanonicalFixtureAndKeepsDecimalHeartbeat() {
        val bytes = fixture("valid/internal-checkpoint.json")
        val checkpoint = codec.decodeCheckpoint(bytes)
        val encoded = codec.encodeCheckpoint(checkpoint)
        assertEquals(mapper.readTree(bytes), mapper.readTree(encoded))
        assertTrue(encoded.size <= 1024)
        assertEquals(18L, checkpoint.payload.heartbeatSeq)
        assertTrue(checkpoint.payload.caughtUp)
        assertEquals(0L, checkpoint.payload.oldestPendingMs)
    }

    @Test
    fun revisionsRemainExactAtSigned64Maximum() {
        val event = codec.decodeChanged(fixture("valid/revision-signed64-max.json"))
        assertEquals(Long.MAX_VALUE, event.payload.scopeRevision)
        assertEquals(
            "9223372036854775807",
            mapper.readTree(codec.encodeChanged(event))["payload"]["scope_revision"].stringValue(),
        )
        val checkpoint = codec.decodeCheckpoint(fixture("valid/internal-checkpoint.json"))
        val maximum =
            checkpoint.copy(payload = checkpoint.payload.copy(heartbeatSeq = Long.MAX_VALUE))
        assertEquals(maximum, codec.decodeCheckpoint(codec.encodeCheckpoint(maximum)))
    }

    @Test
    fun rejectsCanonicalInvalidProducerExamples() {
        listOf(
                "wrong-version",
                "wrong-type",
                "unknown-field",
                "revision-as-number",
                "revision-out-of-range",
                "raw-malformed-json",
                "prohibited-sensitive-fields",
                "missing-required-field",
                "oversized-payload",
            )
            .forEach { name ->
                assertFails(name) { codec.decodeChanged(fixture("invalid/$name.json")) }
            }
    }

    @Test
    fun conditionalScopeFieldsAreRequiredAndForbiddenForEachChange() {
        CHANGES.forEach { name ->
            val original = fixture("valid/internal-$name.json").toString(Charsets.UTF_8)
            val payload = mapper.readTree(original)["payload"]
            val required =
                listOf("channel_id", "recipient_user_id", "membership_id").filter {
                    payload.has(it)
                }
            required.forEach { field ->
                val missing =
                    original
                        .replace(Regex("\\s*\"$field\"\\s*:\\s*\"[^\"]+\",?"), "")
                        .replace(Regex(",\\s*}"), "}")
                assertFails("$name requires $field") { codec.decodeChanged(missing.toByteArray()) }
            }
            listOf("channel_id", "recipient_user_id", "membership_id")
                .filterNot { payload.has(it) }
                .forEach { field ->
                    assertFails("$name forbids $field") {
                        codec.decodeChanged(addPayloadField(original, field, "\"$CHANNEL\""))
                    }
                }
        }
    }

    @Test
    fun rejectsUnknownChangesNullOptionalsAndSensitiveFieldsAtEveryLevel() {
        val original = fixture("valid/internal-channel-activity.json").toString(Charsets.UTF_8)
        assertFails {
            codec.decodeChanged(original.replace("channel_activity", "message_body").toByteArray())
        }
        listOf("channel_id", "recipient_user_id", "membership_id").forEach { field ->
            val base = fixture("valid/internal-channel-read.json").toString(Charsets.UTF_8)
            val nulled = base.replace(Regex("\"$field\"\\s*:\\s*\"[^\"]+\""), "\"$field\":null")
            assertFails { codec.decodeChanged(nulled.toByteArray()) }
        }
        listOf(
                "message_body",
                "message_id",
                "read_count",
                "unread_channel_ids",
                "access_token",
                "session_id",
                "recipients",
            )
            .forEach { field ->
                assertFails(field) {
                    codec.decodeChanged(addPayloadField(original, field, "\"synthetic\""))
                }
            }
    }

    @Test
    fun timestampsAndUuidsUseTheStrictV1Representation() {
        val original = fixture("valid/internal-channel-activity.json").toString(Charsets.UTF_8)
        listOf(
                "2026-10-01T12:00:00Z",
                "2026-10-01T12:00:00.000000Z",
                "2026-10-01T12:00:00.000+00:00",
                "not-a-timestamp",
            )
            .forEach { time ->
                assertFails(time) {
                    codec.decodeChanged(
                        original.replace("2026-10-01T12:00:00.000Z", time).toByteArray()
                    )
                }
            }
        listOf("not-a-uuid", "1-1-1-1-1", "ABCDEF00-0000-4000-8000-000000000001").forEach { id ->
            val changed = original.replace(Regex("\"id\"\\s*:\\s*\"[^\"]+\""), "\"id\":\"$id\"")
            assertFails(id) { codec.decodeChanged(changed.toByteArray()) }
        }
    }

    @Test
    fun rejectsNoncanonicalCountersAndCheckpointBounds() {
        val changed = fixture("valid/internal-channel-activity.json").toString(Charsets.UTF_8)
        listOf("0", "-1", "01", "1.0", "9223372036854775808", "12345678901234567890").forEach {
            value ->
            val invalid =
                changed.replace(
                    Regex("\"scope_revision\"\\s*:\\s*\"[^\"]+\""),
                    "\"scope_revision\":\"$value\"",
                )
            assertFails(value) { codec.decodeChanged(invalid.toByteArray()) }
        }
        val checkpoint = codec.decodeCheckpoint(fixture("valid/internal-checkpoint.json"))
        listOf(-1L, 60_001L).forEach { age ->
            assertFails {
                codec.encodeCheckpoint(
                    checkpoint.copy(payload = checkpoint.payload.copy(oldestPendingMs = age))
                )
            }
        }
        listOf(0L, 60_000L).forEach { age ->
            val expected =
                checkpoint.copy(
                    payload = checkpoint.payload.copy(caughtUp = age == 0L, oldestPendingMs = age)
                )
            assertEquals(expected, codec.decodeCheckpoint(codec.encodeCheckpoint(expected)))
        }
        assertFails {
            codec.encodeCheckpoint(
                checkpoint.copy(payload = checkpoint.payload.copy(heartbeatSeq = 0))
            )
        }
        val bytes = fixture("valid/internal-checkpoint.json").toString(Charsets.UTF_8)
        listOf(
                bytes.replace("\"18\"", "18"),
                bytes.replace("true", "\"true\""),
                bytes.replace("\"oldest_pending_ms\": 0", "\"oldest_pending_ms\": \"0\""),
                bytes.replace("checkpoint.v1", "checkpoint.v2"),
            )
            .forEach { invalid -> assertFails { codec.decodeCheckpoint(invalid.toByteArray()) } }
    }

    @Test
    fun byteLimitsAreInclusiveAndCheckedOnTheReceivedUtf8Body() {
        val changed = padded(fixture("valid/internal-channel-activity.json"), 4096)
        codec.decodeChanged(changed)
        assertFails { codec.decodeChanged(changed + byteArrayOf(32)) }
        val checkpoint = padded(fixture("valid/internal-checkpoint.json"), 1024)
        codec.decodeCheckpoint(checkpoint)
        assertFails { codec.decodeCheckpoint(checkpoint + byteArrayOf(32)) }
    }

    @Test
    fun strictUnreadPolicyDoesNotChangeExistingAdditiveEventContracts() {
        val json =
            """{"id":"$USER","type":"communications.message_created.v1","occurred_at":"2026-10-01T12:00:00Z","future":true,"payload":{"server_id":"$SERVER","channel_id":"$CHANNEL","message_id":"${UUID.randomUUID()}","author_id":"$USER","sequence":"7","created_at":"2026-10-01T12:00:00Z","future":true}}"""
        val type =
            mapper.typeFactory.constructParametricType(
                EventEnvelope::class.java,
                MessageCreatedPayload::class.java,
            )
        assertEquals(
            "communications.message_created.v1",
            mapper.readValue<EventEnvelope<MessageCreatedPayload>>(json, type).type,
        )
    }

    private fun fixture(path: String): ByteArray =
        checkNotNull(javaClass.getResourceAsStream("/contracts/dis-272/$path")).use {
            it.readBytes()
        }

    private fun addPayloadField(json: String, field: String, value: String): ByteArray =
        json
            .replace(Regex("\"payload\"\\s*:\\s*\\{"), "\"payload\":{\"$field\":$value,")
            .toByteArray()

    private fun padded(bytes: ByteArray, limit: Int): ByteArray =
        bytes + ByteArray(limit - bytes.size) { 32 }

    private companion object {
        val CHANGES =
            listOf(
                "channel-activity",
                "channel-read",
                "mark-all-batch",
                "membership",
                "channel-fence",
            )
        val MILLISECOND_UTC = Regex("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$")
    }
}
