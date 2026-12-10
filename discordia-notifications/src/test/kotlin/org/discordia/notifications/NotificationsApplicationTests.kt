package org.discordia.notifications

import java.time.Duration
import kotlin.test.assertEquals
import kotlin.test.assertNull
import org.discordia.notifications.config.HealthReadinessProperties
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.amqp.autoconfigure.RabbitProperties
import org.springframework.boot.jdbc.autoconfigure.DataSourceProperties
import org.springframework.boot.mail.autoconfigure.MailProperties
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.autoconfigure.WebMvcProperties
import org.springframework.context.annotation.Import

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
@Import(DisabledRabbitListenersTestConfiguration::class)
class NotificationsApplicationTests {

    @Autowired private lateinit var dataSourceProperties: DataSourceProperties

    @Autowired private lateinit var rabbitProperties: RabbitProperties

    @Autowired private lateinit var mailProperties: MailProperties

    @Autowired private lateinit var webMvcProperties: WebMvcProperties

    @Autowired private lateinit var healthReadinessProperties: HealthReadinessProperties

    @Test
    fun bindsEnvironmentIntoSpringBootProperties() {
        assertEquals(
            "jdbc:postgresql://localhost:5432/discordia_notifications_test?connectTimeout=2&socketTimeout=2",
            dataSourceProperties.url,
        )
        assertEquals("notifications_app", dataSourceProperties.username)
        assertEquals("localhost", rabbitProperties.host)
        assertEquals(5672, rabbitProperties.port)
        assertEquals("/", rabbitProperties.virtualHost)
        assertEquals("localhost", mailProperties.host)
        assertEquals(3025, mailProperties.port)
        assertEquals(Duration.ofSeconds(2), healthReadinessProperties.timeout)
        assertNull(webMvcProperties.async.requestTimeout)
    }
}
