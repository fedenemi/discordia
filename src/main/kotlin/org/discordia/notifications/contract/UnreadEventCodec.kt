package org.discordia.notifications.contract

import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper

/**
 * Enforces the closed DIS-272 producer contract at the unread wire boundary.
 *
 * Existing notification events remain additive, so their shared mapper deliberately tolerates
 * unknown fields. This codec checks the unread envelope and each conditional payload locally,
 * bounds raw UTF-8 input before parsing, and writes counters as strings so signed 64-bit values
 * cannot be rounded by JSON consumers. It transports invalidation metadata only; it never derives
 * or publishes unread values.
 */
class UnreadEventCodec(private val objectMapper: ObjectMapper) {

    /**
     * Decodes a changed-scope event after enforcing the four-KiB wire bound and exact v1 fields.
     */
    fun decodeChanged(bytes: ByteArray): UnreadChangedEvent {
        val root = readObject(bytes, MAX_CHANGED_BYTES)
        requireFields(root, ENVELOPE_FIELDS)
        val id = uuid(root, "id")
        val type = text(root, "type")
        require(type == CHANGED_TYPE) { "Unsupported unread event type" }
        val occurredAt = timestamp(root, "occurred_at")
        val payloadNode = objectNode(root, "payload")
        val change = text(payloadNode, "change")
        val payload = decodeChangedPayload(payloadNode, change)
        return UnreadChangedEvent(id, type, occurredAt, payload)
    }

    /** Encodes a validated changed event with no absent conditional fields or numeric counters. */
    fun encodeChanged(event: UnreadChangedEvent): ByteArray {
        require(event.type == CHANGED_TYPE) { "Unsupported unread event type" }
        requireMillisecondInstant(event.occurredAt)
        validateChangedPayload(event.payload)

        val payload = objectMapper.createObjectNode()
        payload.put("change", event.payload.change)
        payload.put("server_id", event.payload.serverId.toString())
        event.payload.channelId?.let { payload.put("channel_id", it.toString()) }
        event.payload.recipientUserId?.let { payload.put("recipient_user_id", it.toString()) }
        event.payload.membershipId?.let { payload.put("membership_id", it.toString()) }
        payload.put("scope_epoch", event.payload.scopeEpoch.toString())
        payload.put("scope_revision", event.payload.scopeRevision.toString())

        val root = envelope(event.id, event.type, event.occurredAt, payload)
        return objectMapper.writeValueAsBytes(root).also {
            require(it.size <= MAX_CHANGED_BYTES) { "Unread event exceeds its byte limit" }
        }
    }

    /** Decodes a source checkpoint with its separate one-KiB limit and exact v1 shape. */
    fun decodeCheckpoint(bytes: ByteArray): UnreadCheckpointEvent {
        val root = readObject(bytes, MAX_CHECKPOINT_BYTES)
        requireFields(root, ENVELOPE_FIELDS)
        val id = uuid(root, "id")
        val type = text(root, "type")
        require(type == CHECKPOINT_TYPE) { "Unsupported unread checkpoint type" }
        val occurredAt = timestamp(root, "occurred_at")
        val payload = objectNode(root, "payload")
        requireFields(payload, CHECKPOINT_FIELDS)
        val heartbeatSeq = positiveDecimal(text(payload, "heartbeat_seq"))
        val caughtUp = boolean(payload, "caught_up")
        val oldestPendingMs = integer(payload, "oldest_pending_ms")
        require(oldestPendingMs in 0..MAX_PENDING_AGE_MS) { "Checkpoint age is outside v1 bounds" }
        require(caughtUp == (oldestPendingMs == 0L)) {
            "Checkpoint caught-up state and pending age disagree"
        }
        return UnreadCheckpointEvent(
            id,
            type,
            occurredAt,
            UnreadCheckpointPayload(
                publisherEpoch = uuid(payload, "publisher_epoch"),
                heartbeatSeq = heartbeatSeq,
                caughtUp = caughtUp,
                oldestPendingMs = oldestPendingMs,
            ),
        )
    }

    /** Encodes a validated checkpoint, keeping its heartbeat counter in decimal-string form. */
    fun encodeCheckpoint(event: UnreadCheckpointEvent): ByteArray {
        require(event.type == CHECKPOINT_TYPE) { "Unsupported unread checkpoint type" }
        requireMillisecondInstant(event.occurredAt)
        require(event.payload.heartbeatSeq > 0) { "Checkpoint sequence must be positive" }
        require(event.payload.oldestPendingMs in 0..MAX_PENDING_AGE_MS) {
            "Checkpoint age is outside v1 bounds"
        }
        require(event.payload.caughtUp == (event.payload.oldestPendingMs == 0L)) {
            "Checkpoint caught-up state and pending age disagree"
        }

        val payload = objectMapper.createObjectNode()
        payload.put("publisher_epoch", event.payload.publisherEpoch.toString())
        payload.put("heartbeat_seq", event.payload.heartbeatSeq.toString())
        payload.put("caught_up", event.payload.caughtUp)
        payload.put("oldest_pending_ms", event.payload.oldestPendingMs)
        val root = envelope(event.id, event.type, event.occurredAt, payload)
        return objectMapper.writeValueAsBytes(root).also {
            require(it.size <= MAX_CHECKPOINT_BYTES) { "Unread checkpoint exceeds its byte limit" }
        }
    }

    private fun decodeChangedPayload(node: JsonNode, change: String): UnreadChangedPayload {
        val fields = changedFields(change)
        requireFields(node, fields)
        return UnreadChangedPayload(
            change = change,
            serverId = uuid(node, "server_id"),
            scopeEpoch = uuid(node, "scope_epoch"),
            scopeRevision = positiveDecimal(text(node, "scope_revision")),
            channelId = optionalUuid(node, "channel_id"),
            recipientUserId = optionalUuid(node, "recipient_user_id"),
            membershipId = optionalUuid(node, "membership_id"),
        )
    }

    private fun validateChangedPayload(payload: UnreadChangedPayload) {
        require(payload.scopeRevision > 0) { "Unread scope revision must be positive" }
        requireFields(changedFields(payload.change), payload)
    }

    private fun changedFields(change: String): Set<String> =
        when (change) {
            CHANGE_CHANNEL_ACTIVITY,
            CHANGE_CHANNEL_FENCED ->
                setOf("change", "server_id", "channel_id", "scope_epoch", "scope_revision")
            CHANGE_CHANNEL_READ ->
                setOf(
                    "change",
                    "server_id",
                    "channel_id",
                    "recipient_user_id",
                    "membership_id",
                    "scope_epoch",
                    "scope_revision",
                )
            CHANGE_MARK_ALL_BATCH,
            CHANGE_MEMBERSHIP ->
                setOf(
                    "change",
                    "server_id",
                    "recipient_user_id",
                    "membership_id",
                    "scope_epoch",
                    "scope_revision",
                )
            else -> throw IllegalArgumentException("Unsupported unread change")
        }

    private fun requireFields(node: JsonNode, expected: Set<String>) {
        require(node.isObject && node.propertyNames().toSet() == expected) {
            "Unread JSON fields do not match v1"
        }
    }

    private fun requireFields(expected: Set<String>, payload: UnreadChangedPayload) {
        val present = buildSet {
            add("change")
            add("server_id")
            if (payload.channelId != null) add("channel_id")
            if (payload.recipientUserId != null) add("recipient_user_id")
            if (payload.membershipId != null) add("membership_id")
            add("scope_epoch")
            add("scope_revision")
        }
        require(present == expected) { "Unread change scope fields do not match v1" }
    }

    private fun envelope(id: UUID, type: String, occurredAt: Instant, payload: JsonNode) =
        objectMapper.createObjectNode().also { root ->
            root.put("id", id.toString())
            root.put("type", type)
            root.put("occurred_at", formatTimestamp(occurredAt))
            root.set("payload", payload)
        }

    private fun readObject(bytes: ByteArray, maximumBytes: Int): JsonNode {
        require(bytes.size <= maximumBytes) { "Unread JSON exceeds its byte limit" }
        val root = objectMapper.readTree(bytes)
        require(root != null && root.isObject) { "Unread JSON must be an object" }
        return root
    }

    private fun objectNode(node: JsonNode, field: String): JsonNode {
        val value = node.get(field)
        require(value != null && value.isObject) { "Unread JSON object field is invalid" }
        return value
    }

    private fun text(node: JsonNode, field: String): String {
        val value = node.get(field)
        require(value != null && value.isTextual) { "Unread JSON text field is invalid" }
        return value.textValue()
    }

    private fun boolean(node: JsonNode, field: String): Boolean {
        val value = node.get(field)
        require(value != null && value.isBoolean) { "Unread JSON boolean field is invalid" }
        return value.booleanValue()
    }

    private fun integer(node: JsonNode, field: String): Long {
        val value = node.get(field)
        require(value != null && value.isIntegralNumber) { "Unread JSON integer field is invalid" }
        return value.asText().toLongOrNull()
            ?: throw IllegalArgumentException("Unread JSON integer field is outside its bound")
    }

    private fun uuid(node: JsonNode, field: String): UUID {
        val value = text(node, field)
        require(CANONICAL_UUID.matches(value)) { "Unread UUID is not canonical" }
        return UUID.fromString(value)
    }

    private fun optionalUuid(node: JsonNode, field: String): UUID? =
        if (node.has(field)) uuid(node, field) else null

    private fun timestamp(node: JsonNode, field: String): Instant {
        val value = text(node, field)
        require(MILLISECOND_UTC.matches(value)) { "Unread timestamp is not canonical v1 UTC" }
        return Instant.parse(value)
    }

    private fun positiveDecimal(value: String): Long {
        require(POSITIVE_DECIMAL.matches(value)) { "Unread counter is not canonical decimal" }
        return value.toLongOrNull()
            ?: throw IllegalArgumentException("Unread counter is outside the signed 64-bit range")
    }

    private fun requireMillisecondInstant(value: Instant) {
        require(value.nano % NANOS_PER_MILLISECOND == 0) {
            "Unread timestamp must have millisecond precision"
        }
    }

    private fun formatTimestamp(value: Instant): String {
        requireMillisecondInstant(value)
        return MILLIS_FORMAT.format(value)
    }

    private companion object {
        const val CHANGED_TYPE = "notifications.unread.changed.v1"
        const val CHECKPOINT_TYPE = "notifications.unread.checkpoint.v1"
        const val CHANGE_CHANNEL_ACTIVITY = "channel_activity"
        const val CHANGE_CHANNEL_READ = "channel_read"
        const val CHANGE_MARK_ALL_BATCH = "mark_all_batch"
        const val CHANGE_MEMBERSHIP = "membership"
        const val CHANGE_CHANNEL_FENCED = "channel_fenced"
        const val MAX_CHANGED_BYTES = 4 * 1024
        const val MAX_CHECKPOINT_BYTES = 1024
        const val MAX_PENDING_AGE_MS = 60_000L
        const val NANOS_PER_MILLISECOND = 1_000_000
        val ENVELOPE_FIELDS = setOf("id", "type", "occurred_at", "payload")
        val CHECKPOINT_FIELDS =
            setOf("publisher_epoch", "heartbeat_seq", "caught_up", "oldest_pending_ms")
        val CANONICAL_UUID = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
        val POSITIVE_DECIMAL = Regex("^[1-9][0-9]{0,18}$")
        val MILLISECOND_UTC =
            Regex("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$")
        val MILLIS_FORMAT =
            DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.ROOT)
                .withZone(ZoneOffset.UTC)
    }
}
