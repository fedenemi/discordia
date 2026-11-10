package org.discordia.notifications

import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.config.SafeErrorHandling
import org.discordia.notifications.controller.*
import org.junit.jupiter.api.Test
import org.springframework.http.converter.json.JacksonJsonHttpMessageConverter
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import tools.jackson.databind.json.JsonMapper

class NotificationHistoryContractTests {
    @Test
    fun validatesTrustedIdentityLimitsCursorAndNoStoreWithoutInventingEmptyOnFailure() {
        var calls = 0
        var failure = false
        val store =
            object : NotificationHistoryStore {
                override fun candidates(
                    userId: UUID,
                    limit: Int,
                    cursor: UUID?,
                ): NotificationHistoryCandidatePage {
                    assertEquals(USER, userId)
                    calls++
                    if (failure) throw NotificationHistoryCursorException()
                    return NotificationHistoryCandidatePage(emptyList(), null)
                }

                override fun visible(userId: UUID, items: List<NotificationHistoryCandidate>) =
                    emptyList<NotificationHistoryItem>()

                override fun purgeExpired() = 0
            }
        val mapper =
            JsonMapper.builder()
                .findAndAddModules()
                .also { JacksonConfiguration().strictJsonMapperCustomizer().customize(it) }
                .build()
        val mvc =
            MockMvcBuilders.standaloneSetup(
                    NotificationHistoryController(
                        GetNotificationHistory(
                            ServerUnreadVisibilityPort { error("no candidate requires authority") },
                            store,
                        )
                    )
                )
                .setControllerAdvice(
                    SafeErrorHandling(),
                    ServerUnreadErrorHandling(),
                    NotificationHistoryErrorHandling(),
                )
                .setMessageConverters(JacksonJsonHttpMessageConverter(mapper))
                .build()
        fun request(query: String = "", identity: String? = USER.toString()) =
            mvc.perform(
                    get("/api/v1/notifications/history$query").also {
                        if (identity != null) it.header("X-Discordia-User-Id", identity)
                    }
                )
                .andReturn()
                .response
        val empty = request()
        assertEquals(200, empty.status)
        assertEquals("no-store", empty.getHeader("Cache-Control"))
        assertTrue(mapper.readTree(empty.contentAsString).get("items").isEmpty)
        assertEquals(30, mapper.readTree(empty.contentAsString).get("lookback_days").asInt())
        for (query in listOf("?limit=0", "?limit=51", "?limit=01", "?limit=1.0", "?cursor=bad")) {
            val result = request(query)
            assertEquals(400, result.status, query)
            assertEquals("no-store", result.getHeader("Cache-Control"))
        }
        assertEquals(401, request(identity = null).status)
        assertEquals(401, request(identity = "bad").status)
        assertEquals(1, calls)
        failure = true
        assertEquals(422, request("?cursor=${UUID.randomUUID()}").status)
    }
}
