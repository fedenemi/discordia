package org.discordia.notifications.integration

import java.net.ProxySelector
import java.net.URI
import java.net.http.HttpClient
import java.time.Duration
import java.util.UUID
import kotlin.test.assertEquals
import org.discordia.notifications.application.CommittedChannelSequenceDecision
import org.discordia.notifications.application.CommittedChannelSequenceRequest
import org.discordia.notifications.config.JacksonConfiguration
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.json.JsonMapper

/** Opt-in check of Notifications' actual HTTP adapter against a running Communications service. */
@Timeout(30)
@EnabledIfEnvironmentVariable(
    named = "RUN_COMMUNICATIONS_SEQUENCE_INTEGRATION_TESTS",
    matches = "1",
)
class CommunicationsSequenceContractIntegrationTests {

    @Test
    fun adapterReadsCommittedMissingAndFencedSequencesFromCommunications() {
        val endpoint =
            URI.create(
                "${required("COMMUNICATIONS_SEQUENCE_BASE_URL").trimEnd('/')}/" +
                    "internal/v1/channel-sequence-validations"
            )
        val stage = required("COMMUNICATIONS_SEQUENCE_TEST_STAGE")
        require(stage == "before-deletion" || stage == "after-deletion") {
            "COMMUNICATIONS_SEQUENCE_TEST_STAGE must be before-deletion or after-deletion"
        }
        val serverId = UUID.fromString(required("COMMUNICATIONS_SEQUENCE_SERVER_ID"))
        val channelId = UUID.fromString(required("COMMUNICATIONS_SEQUENCE_CHANNEL_ID"))
        val authHeader = required("INTERNAL_SERVICE_AUTH_HEADER")
        val credential = required("INTERNAL_SERVICE_CREDENTIAL")
        val client =
            HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(Duration.ofSeconds(2))
                .proxy(ProxySelector.of(null))
                .build()
        val adapter =
            HttpCommittedChannelSequenceAdapter(
                endpoint = endpoint,
                client = client,
                responseTimeout = Duration.ofSeconds(2),
                authenticator =
                    InternalRequestAuthenticator { request ->
                        request.header(authHeader, credential)
                    },
                objectMapper = objectMapper(),
                guard =
                    ProviderCallGuard(
                        ProviderCircuitBreaker("Communications", 5, Duration.ofSeconds(10)),
                        ProviderRetryPolicy(3, Duration.ofMillis(100), Duration.ofSeconds(1)),
                    ),
            )

        val firstSequence = adapter.confirm(CommittedChannelSequenceRequest(serverId, channelId, 1))
        if (stage == "before-deletion") {
            assertEquals(
                CommittedChannelSequenceDecision.Committed(serverId, channelId, 1),
                firstSequence,
            )
            assertEquals(
                CommittedChannelSequenceDecision.Rejected,
                adapter.confirm(CommittedChannelSequenceRequest(serverId, channelId, 2)),
            )
        } else {
            assertEquals(CommittedChannelSequenceDecision.Rejected, firstSequence)
        }
    }

    private fun required(name: String): String =
        System.getenv(name)?.takeIf(String::isNotBlank)
            ?: error("$name is required for the Communications sequence integration check")

    private fun objectMapper(): ObjectMapper {
        val builder = JsonMapper.builder()
        JacksonConfiguration().strictJsonMapperCustomizer().customize(builder)
        return builder.build()
    }
}
