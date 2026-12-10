package org.discordia.notifications

import org.discordia.notifications.health.RabbitHealthIndicator
import org.discordia.notifications.health.SchemaHealthIndicator
import org.discordia.notifications.health.SmtpHealthIndicator
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.discordia.testconfig.ReadinessFailureTestConfiguration
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.mockito.BDDMockito.given
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.context.annotation.Import
import org.springframework.test.context.bean.override.mockito.MockitoBean
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.get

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
@Import(ReadinessFailureTestConfiguration::class, DisabledRabbitListenersTestConfiguration::class)
class ReadinessFailureIntegrationTests {

    @Autowired private lateinit var mockMvc: MockMvc

    @MockitoBean(name = "schema") private lateinit var schema: SchemaHealthIndicator

    @MockitoBean(name = "rabbit") private lateinit var rabbit: RabbitHealthIndicator

    @MockitoBean(name = "mail") private lateinit var mail: SmtpHealthIndicator

    @BeforeEach
    fun defaultDependenciesToHealthy() {
        given(schema.health()).willReturn(Health.up().build())
        given(rabbit.health()).willReturn(Health.up().build())
        given(mail.health()).willReturn(Health.up().build())
    }

    @Test
    fun schemaFailureReturns503WithoutAffectingLiveness() {
        given(schema.health()).willReturn(Health.down().build())

        assertUnavailableAndLive()
    }

    @Test
    fun rabbitFailureReturns503WithoutAffectingLiveness() {
        given(rabbit.health()).willReturn(Health.down().build())

        assertUnavailableAndLive()
    }

    @Test
    fun smtpFailureReturns503WithoutAffectingLiveness() {
        given(mail.health()).willReturn(Health.down().build())

        assertUnavailableAndLive()
    }

    private fun assertUnavailableAndLive() {
        mockMvc.get("/readyz").andExpect {
            status { isServiceUnavailable() }
            content { json("""{"status":"unavailable"}""") }
        }
        mockMvc.get("/livez").andExpect {
            status { isOk() }
            content { json("""{"status":"ok"}""") }
        }
    }
}
