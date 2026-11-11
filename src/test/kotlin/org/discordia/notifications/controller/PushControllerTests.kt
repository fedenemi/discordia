package org.discordia.notifications.controller

import java.util.UUID
import kotlin.test.assertEquals
import org.discordia.notifications.application.*
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.config.SafeErrorHandling
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.dao.QueryTimeoutException
import org.springframework.http.MediaType
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.*
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import tools.jackson.databind.json.JsonMapper

/** The public push boundary trusts only Gateway identity and validates every client value. */
class PushControllerTests {
    private val user = UUID.fromString("12000000-0000-4000-8000-00000000000a")
    private val session = UUID.fromString("12000000-0000-4000-8000-000000000002")
    private val installation = UUID.fromString("12000000-0000-4000-8000-000000000003")
    private val registrations = mutableListOf<PushRegistration>()
    private val removals = mutableListOf<Pair<UUID, UUID>>()
    private var enabled = true
    private var failing = false
    private lateinit var mvc: MockMvc

    @BeforeEach
    fun setup() {
        val store =
            object : PushRegistrationStore {
                override fun isEnabled(userId: UUID): Boolean {
                    if (failing) throw QueryTimeoutException("down")
                    return enabled
                }

                override fun setEnabled(userId: UUID, enabled: Boolean) {
                    this@PushControllerTests.enabled = enabled
                }

                override fun register(registration: PushRegistration) {
                    registrations += registration
                }

                override fun unregister(userId: UUID, installationId: UUID) {
                    removals += userId to installationId
                }

                override fun revokeSession(userId: UUID, sessionId: UUID) = 0
            }
        val mapper =
            JsonMapper.builder()
                .also { JacksonConfiguration().strictJsonMapperCustomizer().customize(it) }
                .build()
        mvc =
            MockMvcBuilders.standaloneSetup(PushController(PushPreferences(store)))
                .setControllerAdvice(SafeErrorHandling(), ServerUnreadErrorHandling())
                .setMessageConverters(
                    org.springframework.http.converter.json.JacksonJsonHttpMessageConverter(mapper)
                )
                .build()
    }

    @Test
    fun settingsAreAccountWideSnakeCaseAndNeverCached() {
        mvc.perform(get("/api/v1/notifications/push/settings").header(USER, user))
            .andExpect(status().isOk)
            .andExpect(header().string("Cache-Control", "no-store"))
            .andExpect(jsonPath("$.push_enabled").value(true))
        mvc.perform(
                put("/api/v1/notifications/push/settings")
                    .header(USER, user)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"push_enabled":false}""")
            )
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.push_enabled").value(false))
        for (body in listOf("""{"push_enabled":"false"}""", "{}", """{"push_enabled":0}""")) {
            mvc.perform(
                    put("/api/v1/notifications/push/settings")
                        .header(USER, user)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body)
                )
                .andExpect(status().isBadRequest)
        }
    }

    @Test
    fun registrationBindsGatewayUserAndSessionAndRejectsUnsafeValues() {
        register(
                user.toString(),
                session.toString(),
                """{"platform":"web","token":"abc:DEF_1-2"}""",
            )
            .andExpect(status().isNoContent)
        assertEquals(
            listOf(PushRegistration(user, session, installation, PushPlatform.WEB, "abc:DEF_1-2")),
            registrations,
        )
        register(user.toString(), null, """{"platform":"web","token":"t"}""")
            .andExpect(status().isUnauthorized)
        register(null, session.toString(), """{"platform":"web","token":"t"}""")
            .andExpect(status().isUnauthorized)
        register(
                user.toString().uppercase(),
                session.toString(),
                """{"platform":"web","token":"t"}""",
            )
            .andExpect(status().isUnauthorized)
        listOf(
                """{"platform":"ios","token":"t"}""",
                """{"platform":"android","token":""}""",
                """{"platform":"android","token":"has space"}""",
                """{"platform":"android","token":"${"x".repeat(4097)}"}""",
                """{"platform":"android"}""",
            )
            .forEach {
                register(user.toString(), session.toString(), it).andExpect(status().isBadRequest)
            }
        mvc.perform(
                put("/api/v1/notifications/push/devices/not-a-uuid")
                    .header(USER, user)
                    .header(SESSION, session)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"platform":"web","token":"t"}""")
            )
            .andExpect(status().isBadRequest)
        assertEquals(1, registrations.size)
    }

    @Test
    fun unregisterIsScopedToTheCallerAndStorageFailuresAreSanitized() {
        mvc.perform(delete("/api/v1/notifications/push/devices/$installation").header(USER, user))
            .andExpect(status().isNoContent)
        assertEquals(listOf(user to installation), removals)
        failing = true
        mvc.perform(get("/api/v1/notifications/push/settings").header(USER, user))
            .andExpect(status().isServiceUnavailable)
            .andExpect(jsonPath("$.detail").value("Dependency unavailable"))
    }

    private fun register(user: String?, session: String?, body: String) =
        mvc.perform(
            put("/api/v1/notifications/push/devices/$installation")
                .also { request -> user?.let { request.header(USER, it) } }
                .also { request -> session?.let { request.header(SESSION, it) } }
                .contentType(MediaType.APPLICATION_JSON)
                .content(body)
        )

    private companion object {
        const val USER = "X-Discordia-User-Id"
        const val SESSION = "X-Discordia-Session-Id"
    }
}
