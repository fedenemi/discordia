package org.discordia.notifications

import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.contract.DirectMessageCreatedPayload
import org.discordia.notifications.messaging.DirectMessagePushConsumer
import org.discordia.notifications.messaging.SessionRevocationConsumer
import org.junit.jupiter.api.Test
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import tools.jackson.databind.json.JsonMapper

/** Wire contracts of both push inputs and the delivery outcome rules, without infrastructure. */
class PushContractTests {
    private val mapper =
        JsonMapper.builder()
            .also { JacksonConfiguration().strictJsonMapperCustomizer().customize(it) }
            .build()

    @Test
    fun canonicalDirectMessageFixtureIsAcceptedAndContentFree() {
        val recorded = mutableListOf<DirectMessageCreatedPayload>()
        val consumer = DirectMessagePushConsumer(mapper, DirectMessagePush(recorder(recorded)))
        consumer.consume(fixture().toByteArray())
        assertEquals(
            DirectMessageCreatedPayload(
                UUID.fromString("78000000-0000-4000-8000-000000000002"),
                UUID.fromString("78000000-0000-4000-8000-000000000003"),
                UUID.fromString("78000000-0000-4000-8000-000000000004"),
                UUID.fromString("78000000-0000-4000-8000-000000000005"),
                1,
                Instant.parse("2026-11-11T12:00:00Z"),
            ),
            recorded.single(),
        )
    }

    @Test
    fun incompatibleDirectMessageEventsAreDeadLettered() {
        val consumer =
            DirectMessagePushConsumer(mapper, DirectMessagePush(recorder(mutableListOf())))
        val author = "78000000-0000-4000-8000-000000000004"
        listOf(
                fixture().replace("\"sequence\": \"1\"", "\"sequence\": \"01\""),
                fixture().replace("\"sequence\": \"1\"", "\"sequence\": 1"),
                fixture().replace("78000000-0000-4000-8000-000000000005", author),
                fixture().replace("direct_message_created", "message_created"),
                fixture()
                    .replace(
                        "\"occurred_at\": \"2026-11-11T12:00:00Z\"",
                        "\"occurred_at\": \"2026-11-11T12:00:00+00:00\"",
                    ),
                fixture().replace("\"recipient_id\"", "\"recipient\""),
            )
            .forEach { body ->
                assertFailsWith<AmqpRejectAndDontRequeueException> {
                    consumer.consume(body.toByteArray())
                }
            }
    }

    @Test
    fun usersShapedRevocationsAreReadForTheirIdentifiersOnly() {
        val user = UUID.randomUUID()
        val session = UUID.randomUUID()
        val consumer = SessionRevocationConsumer(mapper, NoRegistrations)
        val body =
            """{"id":"${UUID.randomUUID()}","occurred_at":"2026-11-11T12:00:00.123456+00:00",""" +
                """"payload":{"revoked_at":"2026-11-11T12:00:00+00:00","session_id":"$session",""" +
                """"user_id":"$user"},"type":"users.session_revoked.v1"}"""
        assertEquals(user to session, consumer.parse(body.toByteArray()))
        listOf(
                body.replace("users.session_revoked.v1", "users.session_created.v1"),
                body.replace(session.toString(), session.toString().uppercase()),
                body.replace("\"user_id\":\"$user\"", "\"user_id\":null"),
                "[]",
            )
            .forEach {
                assertFailsWith<AmqpRejectAndDontRequeueException> {
                    consumer.parse(it.toByteArray())
                }
            }
    }

    @Test
    fun deliveryOutcomesRetryThenDropAndRemoveRejectedTokens() {
        val notice =
            PushNotice(
                UUID.randomUUID(),
                UUID.randomUUID(),
                PushPlatform.WEB,
                "t",
                PushKind.DIRECT_MESSAGE,
            )
        val events = mutableListOf<String>()
        var attempt = 0
        val store =
            object : PushDeliveryStore {
                override fun claimNext(lease: Duration): PushClaim =
                    if (attempt == 99) PushClaim.Empty else PushClaim.Ready(notice, ++attempt)

                override fun complete(notice: PushNotice, attempt: Int) {
                    events += "complete:$attempt"
                }

                override fun retry(notice: PushNotice, attempt: Int, delay: Duration) {
                    events += "retry:$attempt:${delay.toSeconds()}"
                }

                override fun removeDevice(notice: PushNotice) {
                    events += "remove"
                }
            }
        var result = PushSendResult.RETRYABLE
        val delivery = PushDelivery(store, { result })
        repeat(4) { assertTrue(delivery.deliverNext()) }
        assertEquals(listOf("retry:1:5", "retry:2:30", "retry:3:120", "complete:4"), events)
        events.clear()
        result = PushSendResult.INVALID_TOKEN
        delivery.deliverNext()
        result = PushSendResult.SENT
        delivery.deliverNext()
        assertEquals(listOf("remove", "complete:6"), events)
        attempt = 99
        assertFalse(delivery.deliverNext())
    }

    private fun recorder(recorded: MutableList<DirectMessageCreatedPayload>) =
        object : PushDeliveryRecorder {
            override fun recordMentions(
                serverId: UUID,
                channelId: UUID,
                messageId: UUID,
                sequence: Long,
                occurredAt: Instant,
                membershipIds: List<UUID>,
            ) = error("not used")

            override fun recordDirectMessage(payload: DirectMessageCreatedPayload): Int {
                recorded += payload
                return 1
            }
        }

    private object NoRegistrations : PushRegistrationStore {
        override fun isEnabled(userId: UUID) = true

        override fun setEnabled(userId: UUID, enabled: Boolean) = Unit

        override fun register(registration: PushRegistration) = Unit

        override fun unregister(userId: UUID, installationId: UUID) = Unit

        override fun revokeSession(userId: UUID, sessionId: UUID) = 0
    }

    private fun fixture() =
        checkNotNull(javaClass.getResource("/contracts/dis-78/direct-message-created.json"))
            .readText()
}
