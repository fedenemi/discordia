package org.discordia.notifications

import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.*
import org.discordia.notifications.controller.*
import org.junit.jupiter.api.Test
import org.springframework.http.MediaType
import org.springframework.http.converter.json.JacksonJsonHttpMessageConverter
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import tools.jackson.databind.json.JsonMapper

class NotificationPreferenceContractTests {
    @Test
    fun validatesIdentityScopeModesAndIntentionalInheritanceReset() {
        val writes = mutableListOf<String?>()
        val access = ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, listOf(CHANNEL))
        val store =
            object : NotificationMuteStore {
                override fun read(userId: UUID, access: ServerUnreadVisibilityDecision.Allowed) =
                    NotificationAlertState(MEMBERSHIP, false, emptyList(), emptyMap())

                override fun set(
                    userId: UUID,
                    access: ServerUnreadVisibilityDecision.Allowed,
                    channelId: UUID?,
                    muted: Boolean,
                ) {
                    error("not mute")
                }

                override fun setPreference(
                    userId: UUID,
                    access: ServerUnreadVisibilityDecision.Allowed,
                    channelId: UUID?,
                    mode: String?,
                ) {
                    assertEquals(USER, userId)
                    writes.add(mode)
                }
            }
        val builder = JsonMapper.builder().findAndAddModules()
        JacksonConfiguration().strictJsonMapperCustomizer().customize(builder)
        val mvc =
            MockMvcBuilders.standaloneSetup(
                    NotificationMuteController(
                        NotificationMutes(ServerUnreadVisibilityPort { access }, store)
                    )
                )
                .setControllerAdvice(SafeErrorHandling(), ServerUnreadErrorHandling())
                .setMessageConverters(JacksonJsonHttpMessageConverter(builder.build()))
                .build()
        fun request(
            body: String,
            user: String? = USER.toString(),
            channel: String = CHANNEL.toString(),
        ): Int {
            val req =
                put("/api/v1/notifications/servers/$SERVER/channels/$channel/preference")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(body)
            if (user != null) req.header("X-Discordia-User-Id", user)
            return mvc.perform(req).andReturn().response.status
        }
        for (mode in listOf("all", "mentions", "none")) assertEquals(
            200,
            request("""{"mode":"$mode"}"""),
        )
        assertEquals(200, request("""{"mode":null}"""))
        assertEquals(listOf("all", "mentions", "none", null), writes)
        for (body in
            listOf(
                "{}",
                "[]",
                "null",
                """{"mode":"bad"}""",
                """{"mode":1}""",
                """{"mode":false}""",
                """{"mode":[]}""",
                """{"mode":"all","mode":"none"}""",
            )) assertEquals(400, request(body), body)
        assertEquals(401, request("""{"mode":"all"}""", null))
        assertEquals(401, request("""{"mode":"all"}""", "bad"))
        assertEquals(400, request("""{"mode":"all"}""", channel = "bad"))
        assertEquals(4, writes.size)
    }
}
