package org.discordia.notifications

import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.contract.DirectMessageCreatedPayload
import org.discordia.notifications.contract.PrivateCallRingEndedPayload
import org.discordia.notifications.contract.PrivateCallRingOutcome
import org.discordia.notifications.contract.PrivateCallRingingPayload
import org.discordia.notifications.messaging.DirectMessagePushConsumer
import org.discordia.notifications.messaging.PrivateCallPushConsumer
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
    fun canonicalPrivateCallFixturesAreRoutedByTheirEventType() {
        val calls = mutableListOf<Any>()
        val consumer =
            PrivateCallPushConsumer(mapper, PrivateCallPush(recorder(mutableListOf(), calls)))
        consumer.consume(fixture(RINGING).toByteArray())
        consumer.consume(fixture(RING_ENDED).toByteArray())
        val ids = (2..5).map { UUID.fromString("39600000-0000-4000-8000-00000000000$it") }
        assertEquals(
            listOf(
                PrivateCallRingingPayload(
                    ids[0],
                    ids[1],
                    ids[2],
                    ids[3],
                    Instant.parse("2026-11-19T12:00:00Z"),
                    Instant.parse("2026-11-19T12:00:30Z"),
                ),
                PrivateCallRingEndedPayload(
                    ids[0],
                    ids[1],
                    ids[2],
                    ids[3],
                    "answered",
                    Instant.parse("2026-11-19T12:00:12Z"),
                ),
            ),
            calls,
        )
        assertEquals(
            listOf("cancelled", "no_answer", "disconnected", "transport_unavailable"),
            PrivateCallRingOutcome.entries.filter { it.missed }.map { it.wire },
        )
    }

    @Test
    fun incompatiblePrivateCallEventsAreDeadLettered() {
        val calls = mutableListOf<Any>()
        val consumer =
            PrivateCallPushConsumer(mapper, PrivateCallPush(recorder(mutableListOf(), calls)))
        val caller = "39600000-0000-4000-8000-000000000004"
        listOf(
                fixture(RINGING).replace("39600000-0000-4000-8000-000000000005", caller),
                fixture(RINGING).replace("12:00:30Z", "12:00:00Z"),
                fixture(RINGING).replace("\"ring_deadline\"", "\"deadline\""),
                fixture(RINGING).replace("private_call_ringing", "private_call_ring_ended"),
                fixture(RINGING).replace("private_call_ringing", "direct_message_created"),
                fixture(RINGING).replace("\"type\": \"communications", "\"type\": \"users"),
                fixture(RING_ENDED).replace("\"answered\"", "\"hung_up\""),
                fixture(RING_ENDED).replace("\"answered\"", "null"),
                fixture(RING_ENDED).replace("12:00:12Z\"\n  }", "12:00:12+00:00\"\n  }"),
                fixture(RING_ENDED).replace("private_call_ring_ended", "private_call_ringing"),
                "[]",
            )
            .forEach { body ->
                assertFailsWith<AmqpRejectAndDontRequeueException>(body) {
                    consumer.consume(body.toByteArray())
                }
            }
        assertEquals(emptyList(), calls)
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

    private fun recorder(
        recorded: MutableList<DirectMessageCreatedPayload>,
        calls: MutableList<Any> = mutableListOf(),
    ) =
        object : PushDeliveryRecorder {
            override fun recordCallRinging(payload: PrivateCallRingingPayload): Int {
                calls += payload
                return 1
            }

            override fun recordCallRingEnded(payload: PrivateCallRingEndedPayload): Int {
                calls += payload
                return 1
            }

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

    private fun fixture(name: String = "dis-78/direct-message-created.json") =
        checkNotNull(javaClass.getResource("/contracts/$name")).readText()

    private companion object {
        const val RINGING = "dis-396/private-call-ringing.json"
        const val RING_ENDED = "dis-396/private-call-ring-ended.json"
    }
}
