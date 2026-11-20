package org.discordia.notifications

import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.config.AmqpTopology
import org.discordia.notifications.config.PushTopology
import org.discordia.notifications.health.DirectMessagesListenerHealthIndicator
import org.discordia.notifications.health.PrivateCallsListenerHealthIndicator
import org.discordia.notifications.health.SessionRevocationsListenerHealthIndicator
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.amqp.core.Message
import org.springframework.amqp.rabbit.core.RabbitAdmin
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.health.contributor.Status
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.http.MediaType
import org.springframework.test.annotation.DirtiesContext
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.testcontainers.rabbitmq.RabbitMQContainer
import org.testcontainers.utility.DockerImageName
import tools.jackson.databind.json.JsonMapper

/**
 * End to end through the real broker, PostgreSQL, HTTP routes, worker and a loopback FCM stub:
 * registration, direct-message and private-call intake, delivery, session revocation and
 * dead-lettering.
 */
@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
@Timeout(120)
class PushRabbitIntegrationTests {
    @Autowired private lateinit var template: RabbitTemplate
    @Autowired private lateinit var admin: RabbitAdmin
    @Autowired private lateinit var mvc: MockMvc
    @Autowired private lateinit var directMessages: DirectMessagesListenerHealthIndicator
    @Autowired private lateinit var revocations: SessionRevocationsListenerHealthIndicator
    @Autowired private lateinit var privateCalls: PrivateCallsListenerHealthIndicator

    @BeforeEach
    fun reset() {
        admin.purgeQueue(PushTopology.DIRECT_MESSAGES_DEAD_LETTER_QUEUE, false)
        admin.purgeQueue(PushTopology.SESSION_REVOCATIONS_DEAD_LETTER_QUEUE, false)
        admin.purgeQueue(PushTopology.PRIVATE_CALLS_DEAD_LETTER_QUEUE, false)
        database.clear()
        fcm.requests.clear()
    }

    @Test
    fun aRegisteredDeviceReceivesOneContentFreeNoticeAndStopsAfterRevocation() {
        assertEquals(Status.UP, directMessages.health().status)
        assertEquals(Status.UP, revocations.health().status)
        register()
        publish(PushTopology.DIRECT_MESSAGES_ROUTING_KEY, directMessage())
        awaitUnread("FCM send", Duration.ofSeconds(20)) { fcm.sends().size == 1 }
        val message = JsonMapper.builder().build().readTree(fcm.sends().single().body)["message"]
        assertEquals("device-token", message["token"].asString())
        assertEquals("direct_message", message["data"]["type"].asString())
        assertFalse(fcm.sends().single().body.contains("hola"))
        awaitUnread("delivery completion") { count("push_deliveries") == 0 }

        publish(
            PushTopology.SESSION_REVOCATIONS_ROUTING_KEY,
            """{"id":"${UUID.randomUUID()}","occurred_at":"2026-11-11T12:00:00.5+00:00",""" +
                """"payload":{"revoked_at":"2026-11-11T12:00:00+00:00","session_id":"$SESSION",""" +
                """"user_id":"$RECIPIENT"},"type":"users.session_revoked.v1"}""",
        )
        awaitUnread("revocation") { count("push_devices") == 0 }
        publish(PushTopology.DIRECT_MESSAGES_ROUTING_KEY, directMessage())
        Thread.sleep(1_500)
        assertEquals(1, fcm.sends().size)
    }

    @Test
    fun aRingingCallRingsTheDeviceAndItsEndReplacesTheNotice() {
        assertEquals(Status.UP, privateCalls.health().status)
        register()
        val call = UUID.randomUUID()
        publish(PushTopology.PRIVATE_CALL_RINGING_ROUTING_KEY, callEvent(call, ringing = true))
        awaitUnread("ring", Duration.ofSeconds(20)) { fcm.sends().size == 1 }
        publish(PushTopology.PRIVATE_CALL_RING_ENDED_ROUTING_KEY, callEvent(call, ringing = false))
        awaitUnread("ring end", Duration.ofSeconds(20)) { fcm.sends().size == 2 }
        val (ring, ended) =
            fcm.sends().map { JsonMapper.builder().build().readTree(it.body)["message"] }
        assertEquals("call", ring["data"]["type"].asString())
        assertEquals("discordia-calls", ring["android"]["notification"]["channel_id"].asString())
        assertEquals("call_ended", ended["data"]["type"].asString())
        assertEquals("rejected", ended["data"]["outcome"].asString())
        assertEquals("Llamada finalizada", ended["notification"]["body"].asString())
        listOf(ring, ended).forEach {
            assertEquals(call.toString(), it["android"]["notification"]["tag"].asString())
            assertEquals(call.toString(), it["data"]["call_id"].asString())
        }
        awaitUnread("delivery completion") { count("push_deliveries") == 0 }

        publish(
            PushTopology.PRIVATE_CALL_RINGING_ROUTING_KEY,
            callEvent(UUID.randomUUID(), ringing = true).replace("\"callee_id\"", "\"callee\""),
        )
        assertNotNull(template.receive(PushTopology.PRIVATE_CALLS_DEAD_LETTER_QUEUE, 10_000))
        assertEquals(0, count("push_deliveries"))
    }

    @Test
    fun malformedInputsAreDeadLetteredWithoutDeliveryWork() {
        register()
        publish(
            PushTopology.DIRECT_MESSAGES_ROUTING_KEY,
            directMessage().replace("\"sequence\":\"1\"", "\"sequence\":1"),
        )
        assertNotNull(template.receive(PushTopology.DIRECT_MESSAGES_DEAD_LETTER_QUEUE, 10_000))
        publish(
            PushTopology.SESSION_REVOCATIONS_ROUTING_KEY,
            """{"type":"users.session_revoked.v1"}""",
        )
        assertNotNull(template.receive(PushTopology.SESSION_REVOCATIONS_DEAD_LETTER_QUEUE, 10_000))
        assertEquals(0, count("push_deliveries"))
        assertEquals(1, count("push_devices"))
    }

    private fun register() {
        mvc.perform(
                put("/api/v1/notifications/push/devices/$INSTALLATION")
                    .header("X-Discordia-User-Id", RECIPIENT)
                    .header("X-Discordia-Session-Id", SESSION)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("""{"platform":"android","token":"device-token"}""")
            )
            .andExpect(status().isNoContent)
    }

    private fun directMessage(): String {
        val now = Instant.now().truncatedTo(ChronoUnit.SECONDS)
        return """{"id":"${UUID.randomUUID()}","type":"communications.direct_message_created.v1",""" +
            """"occurred_at":"$now","payload":{"conversation_id":"${UUID.randomUUID()}",""" +
            """"message_id":"${UUID.randomUUID()}","author_id":"${UUID.randomUUID()}",""" +
            """"recipient_id":"$RECIPIENT","sequence":"1","created_at":"$now"}}"""
    }

    private fun callEvent(call: UUID, ringing: Boolean): String {
        val now = Instant.now().truncatedTo(ChronoUnit.SECONDS)
        val ids =
            """"call_id":"$call","conversation_id":"${UUID.randomUUID()}",""" +
                """"caller_id":"${UUID.randomUUID()}","callee_id":"$RECIPIENT","""
        val (type, facts) =
            if (ringing)
                "private_call_ringing" to
                    """"started_at":"$now","ring_deadline":"${now.plusSeconds(30)}""""
            else "private_call_ring_ended" to """"outcome":"rejected","ended_at":"$now""""
        return """{"id":"${UUID.randomUUID()}","type":"communications.$type.v1",""" +
            """"occurred_at":"$now","payload":{$ids$facts}}"""
    }

    private fun publish(routingKey: String, json: String) =
        template.send(AmqpTopology.EVENTS_EXCHANGE, routingKey, Message(json.toByteArray()))

    private fun count(table: String) =
        database.jdbc.queryForObject("SELECT count(*) FROM $table", Int::class.java)!!

    companion object {
        private val RECIPIENT = UUID.fromString("78000000-0000-4000-8000-0000000000b1")
        private val SESSION = UUID.fromString("78000000-0000-4000-8000-0000000000b2")
        private val INSTALLATION = UUID.fromString("78000000-0000-4000-8000-0000000000b3")
        private val database = UnreadPublicationDatabase().also { it.start() }
        private val fcm = FakeFcm()
        private val broker =
            RabbitMQContainer(DockerImageName.parse("rabbitmq:4.3.5-alpine")).also { it.start() }

        @AfterAll
        @JvmStatic
        fun stop() {
            fcm.close()
            broker.stop()
            database.close()
        }

        @DynamicPropertySource
        @JvmStatic
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("DATABASE_HOST") { database.postgres.host }
            registry.add("DATABASE_PORT") { database.postgres.firstMappedPort }
            registry.add("DATABASE_NAME") { database.postgres.databaseName }
            registry.add("DATABASE_USER") { database.postgres.username }
            registry.add("DATABASE_PASSWORD") { database.postgres.password }
            registry.add("RABBITMQ_HOST") { broker.host }
            registry.add("RABBITMQ_PORT") { broker.amqpPort }
            registry.add("RABBITMQ_USER") { "guest" }
            registry.add("RABBITMQ_PASSWORD") { "guest" }
            registry.add("SMTP_HOST") { "127.0.0.1" }
            registry.add("SMTP_PORT") { 3025 }
            registry.add("PUSH_NOTIFICATIONS_ENABLED") { "true" }
            registry.add("FCM_SERVICE_ACCOUNT_BASE64") { fcm.serviceAccountBase64 }
            registry.add("discordia.push.fcm-base-url") { fcm.baseUrl }
        }
    }
}
