package org.discordia.notifications

import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.discordia.notifications.application.GetServerUnread
import org.discordia.notifications.application.ServerUnreadHandler
import org.discordia.notifications.application.ServerUnreadSnapshot
import org.discordia.notifications.application.ServerUnreadStore
import org.discordia.notifications.application.ServerUnreadVisibilityDecision
import org.discordia.notifications.application.ServerUnreadVisibilityPort
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.config.SafeErrorHandling
import org.discordia.notifications.controller.ServerUnreadController
import org.discordia.notifications.controller.ServerUnreadErrorHandling
import org.discordia.notifications.controller.ServerUnreadResponse
import org.junit.jupiter.api.Test
import org.springframework.http.MediaType
import org.springframework.http.ProblemDetail
import org.springframework.http.converter.ByteArrayHttpMessageConverter
import org.springframework.http.converter.json.JacksonJsonHttpMessageConverter
import org.springframework.http.converter.json.ProblemDetailJacksonMixin
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import tools.jackson.core.JsonGenerator
import tools.jackson.databind.SerializationContext
import tools.jackson.databind.ValueSerializer
import tools.jackson.databind.json.JsonMapper
import tools.jackson.databind.module.SimpleModule

/** Limits apply to the snapshot result and to the same serialized UTF-8 bytes sent by the route. */
class UnreadSnapshotContractTests {
    @Test
    fun exactTenThousandUnreadIdsSucceedAndOneMoreFailsWithoutTruncation() {
        val maximum = List(10_000) { UUID(0, it.toLong() + 1) }
        val response = request(maximum)
        assertEquals(200, response.status)
        val tree = mapper().readTree(response.contentAsByteArray)
        assertEquals(10_000, tree["unread_channel_ids"].size())
        assertEquals(
            setOf("server_id", "has_unread", "unread_channel_ids"),
            tree.propertyNames().toSet(),
        )
        val oversized = request(maximum + UUID(0, 10_001))
        assertSafeTooLarge(oversized)
        assertFalse(oversized.contentAsString.contains(maximum.first().toString()))
    }

    @Test
    fun exactFiveHundredTwelveKibSucceedsAndOneExtraEncodedByteFails() {
        // Control output at the existing serialization boundary. Padding is legal JSON whitespace;
        // it makes an otherwise valid three-field response reach the independent byte limit.
        val atLimit = request(listOf(CHANNEL), 512 * 1024)
        assertEquals(200, atLimit.status)
        assertEquals(512 * 1024, atLimit.contentAsByteArray.size)
        assertEquals(
            mapper()
                .readTree(
                    """{"server_id":"$SERVER","has_unread":true,"unread_channel_ids":["$CHANNEL"]}"""
                ),
            mapper().readTree(atLimit.contentAsByteArray),
        )
        assertSafeTooLarge(request(listOf(CHANNEL), 512 * 1024 + 1))
    }

    @Test
    fun largeVisibilitySetWithFewUnreadChannelsStillProducesAValidSnapshot() {
        val visible = List(10_001) { UUID(0, it.toLong() + 1) }
        var inspected: List<UUID>? = null
        val visibility = ServerUnreadVisibilityPort {
            ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, visible)
        }
        val store =
            object : ServerUnreadStore {
                override fun findUnread(
                    userId: UUID,
                    serverId: UUID,
                    membershipId: UUID,
                    visibleTextChannelIds: List<UUID>,
                    includeMentions: Boolean,
                ): org.discordia.notifications.application.LocalUnreadSnapshot {
                    assertEquals(USER, userId)
                    assertEquals(SERVER, serverId)
                    assertEquals(MEMBERSHIP, membershipId)
                    inspected = visibleTextChannelIds
                    return org.discordia.notifications.application.LocalUnreadSnapshot(
                        listOf(visible.last())
                    )
                }
            }
        val handler = GetServerUnread(visibility, store)
        val response = mvc(handler, mapper()).perform(validRequest()).andReturn().response
        assertEquals(200, response.status)
        assertEquals(visible, inspected)
        assertEquals(1, mapper().readTree(response.contentAsString)["unread_channel_ids"].size())
    }

    @Test
    fun trustedIdentityValidationStillPrecedesTheSnapshotAndLimitChecks() {
        var calls = 0
        val handler = ServerUnreadHandler {
            calls++
            ServerUnreadSnapshot(SERVER, emptyList())
        }
        val client = mvc(handler, mapper())
        assertEquals(401, client.perform(get(PATH)).andReturn().response.status)
        assertEquals(
            401,
            client
                .perform(get(PATH).header("X-Discordia-User-Id", "not-a-uuid"))
                .andReturn()
                .response
                .status,
        )
        assertEquals(
            400,
            client
                .perform(
                    get("/api/v1/notifications/servers/not-a-uuid/unread")
                        .header("X-Discordia-User-Id", USER)
                )
                .andReturn()
                .response
                .status,
        )
        assertEquals(0, calls)
    }

    @Test
    fun mentionEntriesRespectBothCountAndCombinedSerializedByteBounds() {
        val channels = List(10_000) { UUID(0, it.toLong() + 1) }
        fun requestMentions(ids: List<UUID>) =
            mvc(
                    ServerUnreadHandler {
                        ServerUnreadSnapshot(
                            SERVER,
                            channels,
                            mentionState =
                                org.discordia.notifications.application.MentionState(
                                    MEMBERSHIP,
                                    ids.associate { it.toString() to "7" },
                                ),
                        )
                    },
                    mapper(),
                )
                .perform(validRequest().param("include_mentions", "true"))
                .andReturn()
                .response
        assertSafeTooLarge(requestMentions(channels)) // Combined lists exceed 512 KiB.
        assertSafeTooLarge(requestMentions(channels + UUID(0, 10_001)))
    }

    private fun request(channels: List<UUID>, byteSize: Int? = null) =
        mvc(ServerUnreadHandler { ServerUnreadSnapshot(SERVER, channels) }, mapper(byteSize))
            .perform(validRequest())
            .andReturn()
            .response

    private fun mvc(handler: ServerUnreadHandler, mapper: JsonMapper) =
        MockMvcBuilders.standaloneSetup(ServerUnreadController(handler, mapper))
            .setControllerAdvice(SafeErrorHandling(), ServerUnreadErrorHandling())
            .setMessageConverters(
                ByteArrayHttpMessageConverter(),
                JacksonJsonHttpMessageConverter(mapper),
            )
            .build()

    private fun mapper(byteSize: Int? = null): JsonMapper {
        val builder = JsonMapper.builder().findAndAddModules()
        builder.addMixIn(ProblemDetail::class.java, ProblemDetailJacksonMixin::class.java)
        JacksonConfiguration().strictJsonMapperCustomizer().customize(builder)
        if (byteSize != null)
            builder.addModule(
                SimpleModule("snapshot-size-fixture")
                    .addSerializer(
                        ServerUnreadResponse::class.java,
                        PaddedSnapshotSerializer(byteSize),
                    )
            )
        return builder.build()
    }

    private fun assertSafeTooLarge(response: org.springframework.mock.web.MockHttpServletResponse) {
        assertEquals(503, response.status)
        assertTrue(
            checkNotNull(response.contentType).startsWith(MediaType.APPLICATION_PROBLEM_JSON_VALUE)
        )
        val tree = mapper().readTree(response.contentAsString)
        assertEquals("snapshot_scope_too_large", tree["code"].stringValue())
        listOf("stack", "exception", "SELECT", "password", "jdbc:", "org.discordia").forEach {
            assertFalse(response.contentAsString.contains(it), it)
        }
    }

    private fun validRequest() = get(PATH).header("X-Discordia-User-Id", USER)

    private class PaddedSnapshotSerializer(private val byteSize: Int) :
        ValueSerializer<ServerUnreadResponse>() {
        override fun serialize(
            value: ServerUnreadResponse,
            generator: JsonGenerator,
            context: SerializationContext,
        ) {
            val channels = value.unreadChannelIds.joinToString(",") { "\"$it\"" }
            val json =
                """{"server_id":"${value.serverId}","has_unread":${value.hasUnread},"unread_channel_ids":[$channels]}"""
            generator.writeRawValue(
                json + " ".repeat(byteSize - json.toByteArray(Charsets.UTF_8).size)
            )
        }
    }

    private companion object {
        val PATH = "/api/v1/notifications/servers/$SERVER/unread"
    }
}
