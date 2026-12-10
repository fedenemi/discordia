package org.discordia.notifications

import com.icegreen.greenmail.util.GreenMail
import com.icegreen.greenmail.util.ServerSetup
import java.time.Duration
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import org.discordia.notifications.config.ChannelActivityTopology
import org.discordia.notifications.config.MembershipTopology
import org.discordia.notifications.config.ServerDeletionTopology
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Test
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.amqp.rabbit.listener.SimpleMessageListenerContainer
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.SpringBootTest.WebEnvironment
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.context.ApplicationContext
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.get
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName

@SpringBootTest(webEnvironment = WebEnvironment.MOCK)
@AutoConfigureMockMvc
@Testcontainers
class ReadinessIntegrationTests {

    @Autowired lateinit var mockMvc: MockMvc
    @Autowired lateinit var applicationContext: ApplicationContext
    @Autowired lateinit var jdbc: JdbcTemplate

    @Test
    fun missingUnreadIndexReturnsUnavailableEvenWhenLivePublicationIsDisabled() {
        val index = "ix_unread_publication_pending"
        val definition =
            jdbc.queryForObject(
                "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ?",
                String::class.java,
                index,
            )!!
        jdbc.execute("DROP INDEX $index")
        try {
            mockMvc.get("/readyz").andExpect {
                status { isServiceUnavailable() }
                content { json("""{"status":"unavailable"}""") }
            }
            mockMvc.get("/livez").andExpect { status { isOk() } }
        } finally {
            jdbc.execute(definition)
        }
    }

    @Test
    fun missingServerDeletionIndexReturnsUnavailable() {
        val index = "ix_server_deletions_cleanup"
        val definition =
            jdbc.queryForObject(
                "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ?",
                String::class.java,
                index,
            )!!
        jdbc.execute("DROP INDEX $index")
        try {
            mockMvc.get("/readyz").andExpect {
                status { isServiceUnavailable() }
                content { json("""{"status":"unavailable"}""") }
            }
            mockMvc.get("/livez").andExpect { status { isOk() } }
        } finally {
            jdbc.execute(definition)
        }
    }

    @Test
    fun reportsReadyWhenAllDependenciesRespond() {
        val channelActivity = listener(ChannelActivityTopology.LISTENER_ID)
        val membership = listener(MembershipTopology.LISTENER_ID)
        val serverDeletion = listener(ServerDeletionTopology.LISTENER_ID)
        await("required listener startups") {
            hasActiveConsumer(channelActivity) &&
                hasActiveConsumer(membership) &&
                hasActiveConsumer(serverDeletion)
        }

        mockMvc.get("/readyz").andExpect {
            status { isOk() }
            content { json("""{"status":"ok"}""") }
        }
    }

    @Test
    fun readinessFollowsChannelActivityListenerStopAndRecovery() {
        val listener = listener(ChannelActivityTopology.LISTENER_ID)

        listener.stop()
        try {
            mockMvc.get("/readyz").andExpect {
                status { isServiceUnavailable() }
                content { json("""{"status":"unavailable"}""") }
            }
        } finally {
            listener.start()
        }

        await("listener restart") { hasActiveConsumer(listener) }
        mockMvc.get("/readyz").andExpect {
            status { isOk() }
            content { json("""{"status":"ok"}""") }
        }
    }

    @Test
    fun readinessFollowsMembershipListenerStopAndRecovery() {
        val listener = listener(MembershipTopology.LISTENER_ID)

        listener.stop()
        try {
            mockMvc.get("/readyz").andExpect {
                status { isServiceUnavailable() }
                content { json("""{"status":"unavailable"}""") }
            }
        } finally {
            listener.start()
        }

        await("membership listener restart") { hasActiveConsumer(listener) }
        mockMvc.get("/readyz").andExpect {
            status { isOk() }
            content { json("""{"status":"ok"}""") }
        }
    }

    @Test
    fun readinessFollowsServerDeletionListenerStopAndRecovery() {
        val listener = listener(ServerDeletionTopology.LISTENER_ID)

        listener.stop()
        try {
            mockMvc.get("/readyz").andExpect {
                status { isServiceUnavailable() }
                content { json("""{"status":"unavailable"}""") }
            }
        } finally {
            listener.start()
        }

        await("server-deletion listener restart") { hasActiveConsumer(listener) }
        mockMvc.get("/readyz").andExpect {
            status { isOk() }
            content { json("""{"status":"ok"}""") }
        }
    }

    private fun listener(listenerId: String): SimpleMessageListenerContainer {
        val registry = applicationContext.getBean(RabbitListenerEndpointRegistry::class.java)
        return assertNotNull(registry.getListenerContainer(listenerId))
            as SimpleMessageListenerContainer
    }

    private fun hasActiveConsumer(listener: SimpleMessageListenerContainer): Boolean =
        listener.isRunning && listener.isActive && listener.activeConsumerCount > 0

    private fun await(description: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + Duration.ofSeconds(5).toNanos()
        while (System.nanoTime() < deadline) {
            if (condition()) return
            Thread.sleep(25)
        }
        assertTrue(condition(), "Timed out waiting for $description")
    }

    companion object {
        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:17-bookworm"))
                .withDatabaseName("discordia_notifications_test")

        @Container
        @JvmField
        val rabbitmq = RabbitMQContainer(DockerImageName.parse("rabbitmq:4.3.5-alpine"))

        @JvmField
        val greenMail =
            GreenMail(ServerSetup(0, "127.0.0.1", ServerSetup.PROTOCOL_SMTP)).also { it.start() }

        @JvmStatic
        @DynamicPropertySource
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("DATABASE_HOST", postgres::getHost)
            registry.add("DATABASE_PORT", postgres::getFirstMappedPort)
            registry.add("DATABASE_NAME", postgres::getDatabaseName)
            registry.add("DATABASE_USER", postgres::getUsername)
            registry.add("DATABASE_PASSWORD", postgres::getPassword)
            registry.add("spring.flyway.enabled") { true }
            registry.add("spring.flyway.user", postgres::getUsername)
            registry.add("spring.flyway.password", postgres::getPassword)
            registry.add("spring.flyway.placeholders.runtime_role", postgres::getUsername)
            registry.add("RABBITMQ_HOST", rabbitmq::getHost)
            registry.add("RABBITMQ_PORT", rabbitmq::getAmqpPort)
            registry.add("RABBITMQ_USER") { "guest" }
            registry.add("RABBITMQ_PASSWORD") { "guest" }
            registry.add("SMTP_HOST") { "127.0.0.1" }
            registry.add("SMTP_PORT") { greenMail.smtp.port }
        }

        @JvmStatic
        @AfterAll
        fun stopGreenMail() {
            greenMail.stop()
        }
    }
}
