package org.discordia.notifications.controller

import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import org.discordia.notifications.application.ChannelAccessDeniedException
import org.discordia.notifications.application.ChannelNotFoundException
import org.discordia.notifications.application.ChannelReadAdvanceOutcome
import org.discordia.notifications.application.ChannelReadAdvanceResult
import org.discordia.notifications.application.DependencyUnavailableException
import org.discordia.notifications.application.MarkChannelReadCommand
import org.discordia.notifications.application.MarkChannelReadHandler
import org.discordia.notifications.application.ReadStateConflictException
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.config.SafeErrorHandling
import org.hamcrest.Matchers.containsString
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertAll
import org.springframework.http.MediaType
import org.springframework.test.json.JsonCompareMode
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.content
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import tools.jackson.databind.json.JsonMapper

class MarkChannelReadControllerTests {

    private val handler = RecordingHandler()
    private lateinit var mockMvc: MockMvc

    @BeforeEach
    fun setUp() {
        handler.reset()
        val mapperBuilder = JsonMapper.builder()
        JacksonConfiguration().strictJsonMapperCustomizer().customize(mapperBuilder)
        mockMvc =
            MockMvcBuilders.standaloneSetup(MarkChannelReadController(handler))
                .setControllerAdvice(SafeErrorHandling(), MarkChannelReadErrorHandling())
                .setMessageConverters(
                    org.springframework.http.converter.json.JacksonJsonHttpMessageConverter(
                        mapperBuilder.build()
                    )
                )
                .build()
    }

    @Test
    fun acceptsCanonicalServerChannelAndTrustedUserAndReturnsEffectiveProgress() {
        mockMvc
            .perform(validRequest())
            .andExpect(status().isOk)
            .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
            .andExpect(
                content()
                    .json(
                        """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","read_sequence":"42"}""",
                        JsonCompareMode.STRICT,
                    )
            )

        assertEquals(
            MarkChannelReadCommand(USER_ID, SERVER_ID, CHANNEL_ID, 42),
            handler.commands.single(),
        )
    }

    @Test
    fun olderOrEqualRetryReturnsTheHandlerEffectiveHighWater() {
        handler.result = ChannelReadAdvanceResult(ChannelReadAdvanceOutcome.UNCHANGED, 57)

        mockMvc
            .perform(validRequest())
            .andExpect(status().isOk)
            .andExpect(
                content()
                    .json(
                        """{"server_id":"$SERVER_ID","channel_id":"$CHANNEL_ID","read_sequence":"57"}""",
                        JsonCompareMode.STRICT,
                    )
            )
    }

    @Test
    fun rejectsInvalidPathAndSequenceBeforeCallingApplication() {
        val invalidRequests =
            listOf(
                put("/api/v1/notifications/servers/not-a-uuid/channels/$CHANNEL_ID/read-progress")
                    .content(VALID_BODY),
                put("/api/v1/notifications/servers/$SERVER_ID/channels/NOT-A-UUID/read-progress")
                    .content(VALID_BODY),
                put(PATH).content("""{"sequence":"0"}"""),
                put(PATH).content("""{"sequence":42}"""),
            )

        invalidRequests.forEach { request ->
            mockMvc
                .perform(
                    request
                        .header(MarkChannelReadController.TRUSTED_USER_ID_HEADER, USER_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                )
                .andExpect(status().isBadRequest)
        }

        assertEquals(emptyList(), handler.commands)
    }

    @Test
    fun rejectsUppercaseServerUuidBeforeCallingApplication() {
        mockMvc
            .perform(
                put(
                        "/api/v1/notifications/servers/AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA" +
                            "/channels/$CHANNEL_ID/read-progress"
                    )
                    .header(MarkChannelReadController.TRUSTED_USER_ID_HEADER, USER_ID)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(VALID_BODY)
            )
            .andExpect(status().isBadRequest)

        assertEquals(emptyList(), handler.commands)
    }

    @Test
    fun rejectsUppercaseChannelUuidBeforeCallingApplication() {
        mockMvc
            .perform(
                put(
                        "/api/v1/notifications/servers/$SERVER_ID" +
                            "/channels/BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB/read-progress"
                    )
                    .header(MarkChannelReadController.TRUSTED_USER_ID_HEADER, USER_ID)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(VALID_BODY)
            )
            .andExpect(status().isBadRequest)

        assertEquals(emptyList(), handler.commands)
    }

    @Test
    fun missingMalformedAndNoncanonicalTrustedIdentityReturnsUnauthorized() {
        val requests =
            listOf(
                put(PATH),
                put(PATH).header(MarkChannelReadController.TRUSTED_USER_ID_HEADER, "not-a-uuid"),
                put(PATH)
                    .header(
                        MarkChannelReadController.TRUSTED_USER_ID_HEADER,
                        "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA",
                    ),
            )

        requests.forEach { request ->
            mockMvc
                .perform(request.contentType(MediaType.APPLICATION_JSON).content(VALID_BODY))
                .andExpect(status().isUnauthorized)
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
        }

        assertEquals(emptyList(), handler.commands)
    }

    @Test
    fun bodyIdentityCannotOverrideTrustedHeader() {
        val forged = UUID.fromString("00000000-0000-0000-0000-000000000099")

        mockMvc
            .perform(
                put(PATH)
                    .header(MarkChannelReadController.TRUSTED_USER_ID_HEADER, USER_ID)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"sequence":"42","user_id":"$forged"}""")
            )
            .andExpect(status().isOk)

        assertEquals(USER_ID, handler.commands.single().userId)
    }

    @Test
    fun mapsDenialMissingChannelConflictAndUnavailableToSanitizedResponses() {
        val cases =
            listOf(
                Triple(ChannelAccessDeniedException(), 404, "Channel not found"),
                Triple(ChannelNotFoundException(), 404, "Channel not found"),
                Triple(ReadStateConflictException(), 409, "Read state conflict"),
                Triple(
                    DependencyUnavailableException(
                        IllegalStateException("http://internal.example Bearer secret credential")
                    ),
                    503,
                    "Dependency unavailable",
                ),
            )

        cases.forEach { (failure, expectedStatus, expectedTitle) ->
            handler.failure = failure
            val response =
                mockMvc
                    .perform(validRequest())
                    .andExpect(status().`is`(expectedStatus))
                    .andExpect(
                        content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON)
                    )
                    .andExpect(content().string(containsString(expectedTitle)))
                    .andReturn()
                    .response

            assertAll(
                { assertFalse(response.contentAsString.contains("internal.example")) },
                { assertFalse(response.contentAsString.contains("Bearer")) },
                { assertFalse(response.contentAsString.contains("secret")) },
            )
            handler.failure = null
            handler.commands.clear()
        }
    }

    @Test
    fun responsesNeverApproveCors() {
        mockMvc
            .perform(validRequest())
            .andExpect(status().isOk)
            .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
            .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"))

        mockMvc
            .perform(
                put(PATH)
                    .header(MarkChannelReadController.TRUSTED_USER_ID_HEADER, USER_ID)
                    .contentType(MediaType.TEXT_PLAIN)
                    .content(VALID_BODY)
            )
            .andExpect(status().isUnsupportedMediaType)
            .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
    }

    private fun validRequest() =
        put(PATH)
            .header(MarkChannelReadController.TRUSTED_USER_ID_HEADER, USER_ID)
            .contentType(MediaType.APPLICATION_JSON)
            .content(VALID_BODY)

    private class RecordingHandler : MarkChannelReadHandler {
        val commands = mutableListOf<MarkChannelReadCommand>()
        var result = ChannelReadAdvanceResult(ChannelReadAdvanceOutcome.ADVANCED, 42)
        var failure: RuntimeException? = null

        override fun markRead(command: MarkChannelReadCommand): ChannelReadAdvanceResult {
            commands += command
            failure?.let { throw it }
            return result
        }

        fun reset() {
            commands.clear()
            result = ChannelReadAdvanceResult(ChannelReadAdvanceOutcome.ADVANCED, 42)
            failure = null
        }
    }

    companion object {
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000001")
        private val SERVER_ID = UUID.fromString("00000000-0000-0000-0000-000000000002")
        private val CHANNEL_ID = UUID.fromString("00000000-0000-0000-0000-000000000004")
        private const val VALID_BODY = """{"sequence":"42"}"""
        private val PATH =
            "/api/v1/notifications/servers/$SERVER_ID/channels/$CHANNEL_ID/read-progress"
    }
}
