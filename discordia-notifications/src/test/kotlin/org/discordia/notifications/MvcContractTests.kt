package org.discordia.notifications

import jakarta.validation.Valid
import jakarta.validation.constraints.NotBlank
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.http.MediaType
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.content
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RestController

@SpringBootTest(
    properties =
        [
            "DATABASE_HOST=localhost",
            "DATABASE_PORT=5432",
            "DATABASE_NAME=discordia_notifications_test",
            "DATABASE_USER=notifications_app",
            "DATABASE_PASSWORD=runtime-password",
            "RABBITMQ_HOST=localhost",
            "RABBITMQ_PORT=5672",
            "RABBITMQ_USER=notifications",
            "RABBITMQ_PASSWORD=rabbit-password",
            "SMTP_HOST=localhost",
            "SMTP_PORT=3025",
            "HEALTH_READINESS_TIMEOUT_SECONDS=2",
            "spring.jpa.hibernate.ddl-auto=none",
            "spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect",
            "spring.jpa.properties.hibernate.boot.allow_jdbc_metadata_access=false",
        ]
)
@AutoConfigureMockMvc
@Import(MvcContractTestConfiguration::class, DisabledRabbitListenersTestConfiguration::class)
class MvcContractTests {

    @Autowired private lateinit var mockMvc: MockMvc

    @Autowired private lateinit var endpoint: ContractEndpoint

    @BeforeEach
    fun resetEndpoint() {
        endpoint.invocations.set(0)
        endpoint.validationInvocations.set(0)
    }

    @Test
    fun malformedBodiesAreRejectedBeforeTheEndpointRuns() {
        val result =
            mockMvc
                .perform(
                    post("/contract")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""{"server_id":1}""")
                )
                .andExpect(status().isBadRequest)
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(
                    content().string(org.hamcrest.Matchers.containsString("Malformed request"))
                )
                .andReturn()

        assertEquals(0, endpoint.invocations.get())
        assertFalse(result.response.contentAsString.contains("server_id"))
        assertFalse(result.response.contentAsString.contains("Invalid UUID"))
    }

    @Test
    fun unsupportedMediaTypesAreRejectedBeforeTheEndpointRuns() {
        mockMvc
            .perform(post("/contract").contentType(MediaType.TEXT_PLAIN).content("not-json"))
            .andExpect(status().isUnsupportedMediaType)
            .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
            .andExpect(
                content().string(org.hamcrest.Matchers.containsString("Unsupported media type"))
            )

        assertEquals(0, endpoint.invocations.get())
    }

    @Test
    fun validationFailuresAreSanitizedBeforeTheEndpointRuns() {
        mockMvc
            .perform(
                post("/validated-contract")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"value":""}""")
            )
            .andExpect(status().isBadRequest)
            .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
            .andExpect(content().string(org.hamcrest.Matchers.containsString("Invalid request")))

        assertEquals(0, endpoint.validationInvocations.get())
    }

    @Test
    fun directResponsesAndPreflightDoNotApproveCors() {
        val validBody =
            """
            {
              "server_id": "00000000-0000-0000-0000-000000000001",
              "channel_id": "00000000-0000-0000-0000-000000000002",
              "message_id": "00000000-0000-0000-0000-000000000003",
              "author_id": "00000000-0000-0000-0000-000000000004",
              "sequence": "7",
              "created_at": "2025-01-02T03:04:05Z"
            }
            """
                .trimIndent()

        mockMvc
            .perform(post("/contract").contentType(MediaType.APPLICATION_JSON).content(validBody))
            .andExpect(status().isOk)
            .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
            .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
            .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"))

        mockMvc
            .perform(
                options("/contract")
                    .header("Origin", "https://app.discordia.test")
                    .header("Access-Control-Request-Method", "POST")
            )
            .andExpect(status().isOk)
            .andExpect(header().doesNotExist("Access-Control-Allow-Origin"))
            .andExpect(header().doesNotExist("Access-Control-Allow-Credentials"))
    }
}

@TestConfiguration(proxyBeanMethods = false)
class MvcContractTestConfiguration {

    @Bean fun contractEndpoint() = ContractEndpoint()
}

@RestController
class ContractEndpoint {

    val invocations = AtomicInteger()
    val validationInvocations = AtomicInteger()

    @PostMapping(path = ["/contract"], consumes = [MediaType.APPLICATION_JSON_VALUE])
    fun accept(
        @RequestBody payload: org.discordia.notifications.contract.MessageCreatedPayload
    ): Map<String, String> {
        invocations.incrementAndGet()
        return mapOf("status" to "accepted")
    }

    @PostMapping(path = ["/validated-contract"], consumes = [MediaType.APPLICATION_JSON_VALUE])
    fun acceptValidated(
        @Valid @RequestBody payload: ValidatedContractRequest
    ): Map<String, String> {
        validationInvocations.incrementAndGet()
        return mapOf("status" to "accepted")
    }
}

data class ValidatedContractRequest(@field:NotBlank val value: String)
