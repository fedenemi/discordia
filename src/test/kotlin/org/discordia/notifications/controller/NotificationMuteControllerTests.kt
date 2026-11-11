package org.discordia.notifications.controller

import java.util.UUID
import kotlin.test.assertEquals
import org.discordia.notifications.application.*
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.config.SafeErrorHandling
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.http.MediaType
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.*
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import tools.jackson.databind.json.JsonMapper

/**
 * The public boundary rejects malformed identity/bodies and preserves the legacy unread response.
 */
class NotificationMuteControllerTests {
    private val user = UUID.fromString("12000000-0000-4000-8000-000000000001")
    private val server = UUID.fromString("10000000-0000-4000-8000-000000000001")
    private val channel = UUID.fromString("11000000-0000-4000-8000-000000000001")
    private val member = UUID.fromString("13000000-0000-4000-8000-000000000001")
    private val writes = mutableListOf<Pair<UUID?, Boolean>>()
    private lateinit var mvc: MockMvc

    @BeforeEach
    fun setup() {
        writes.clear()
        val state =
            NotificationAlertState(member, false, emptyList(), mapOf(channel.toString() to "7"))
        val store =
            object : NotificationMuteStore {
                override fun read(userId: UUID, access: ServerUnreadVisibilityDecision.Allowed) =
                    state

                override fun setPreference(
                    userId: UUID,
                    access: ServerUnreadVisibilityDecision.Allowed,
                    channelId: UUID?,
                    mode: String?,
                ) {
                    error("Preference write is not part of this mute fixture")
                }

                override fun set(
                    userId: UUID,
                    access: ServerUnreadVisibilityDecision.Allowed,
                    channelId: UUID?,
                    muted: Boolean,
                ) {
                    assertEquals(user, userId)
                    writes += channelId to muted
                }
            }
        val visibility = ServerUnreadVisibilityPort {
            ServerUnreadVisibilityDecision.Allowed(server, member, 1, listOf(channel))
        }
        val mapper =
            JsonMapper.builder()
                .also { JacksonConfiguration().strictJsonMapperCustomizer().customize(it) }
                .build()
        mvc =
            MockMvcBuilders.standaloneSetup(
                    NotificationMuteController(NotificationMutes(visibility, store)),
                    ServerUnreadController(
                        ServerUnreadHandler { request ->
                            ServerUnreadSnapshot(
                                server,
                                listOf(channel),
                                if (request.includeAlertState) state else null,
                            )
                        },
                        mapper,
                    ),
                )
                .setControllerAdvice(SafeErrorHandling(), ServerUnreadErrorHandling())
                .setMessageConverters(
                    org.springframework.http.converter.ByteArrayHttpMessageConverter(),
                    org.springframework.http.converter.json.JacksonJsonHttpMessageConverter(mapper),
                )
                .build()
    }

    @Test
    fun authenticatedServerAndChannelWritesUseOnlyTrustedIdentity() {
        for (path in listOf("/mute", "/channels/$channel/mute")) {
            mvc.perform(
                    put("/api/v1/notifications/servers/$server$path")
                        .header("X-Discordia-User-Id", user)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""{"muted":true}""")
                )
                .andExpect(status().isOk)
                .andExpect(jsonPath("$.membership_id").value(member.toString()))
        }
        assertEquals(listOf(null to true, channel to true), writes)
    }

    @Test
    fun rejectsMissingIdentityAndNonBooleanOrMissingBody() {
        mvc.perform(
                put("/api/v1/notifications/servers/$server/mute")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"muted":true}""")
            )
            .andExpect(status().isUnauthorized)
        for (body in
            listOf("{}", """{"muted":null}""", """{"muted":"true"}""", """{"muted":1}""")) {
            mvc.perform(
                    put("/api/v1/notifications/servers/$server/mute")
                        .header("X-Discordia-User-Id", user)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body)
                )
                .andExpect(status().isBadRequest)
        }
        assertEquals(emptyList(), writes)
    }

    @Test
    fun unreadMetadataIsOptInAndInvisibleChannelsCannotBeMuted() {
        mvc.perform(
                get("/api/v1/notifications/servers/$server/unread")
                    .header("X-Discordia-User-Id", user)
            )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.server_id").value(server.toString()))
            .andExpect(jsonPath("$.has_unread").value(true))
            .andExpect(jsonPath("$.alert_state").doesNotExist())
        mvc.perform(
                get("/api/v1/notifications/servers/$server/unread?include_alert_state=true")
                    .header("X-Discordia-User-Id", user)
            )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.alert_state.channel_sequences['$channel']").value("7"))
        mvc.perform(
                put("/api/v1/notifications/servers/$server/channels/${UUID.randomUUID()}/mute")
                    .header("X-Discordia-User-Id", user)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"muted":true}""")
            )
            .andExpect(status().isNotFound)
    }
}
