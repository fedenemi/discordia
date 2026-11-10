package org.discordia.notifications

import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.contract.*
import org.discordia.notifications.messaging.*
import org.junit.jupiter.api.Test
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.amqp.ImmediateRequeueAmqpException
import org.springframework.amqp.core.Message
import tools.jackson.databind.json.JsonMapper

/** The fixture is the handoff contract for the independently maintained Communications producer. */
class MessageMentionsContractTests {
    @Test
    fun acceptsCanonicalFixtureAndKeepsSourceMembership() {
        var captured: MessageMentionsCreatedPayload? = null
        val consumer = consumer {
            captured = it
            1
        }
        assertEquals(1, consumer.consume(fixture().toByteArray()))
        assertEquals(listOf(MentionRecipient(USER, MEMBERSHIP)), captured!!.recipients)
        assertEquals(7L, captured.sequence)
        assertEquals(
            1,
            consumer.consume(
                fixture()
                    .replace("\"sequence\": \"7\"", "\"sequence\": \"9223372036854775807\"")
                    .toByteArray()
            ),
        )
    }

    @Test
    fun rejectsMalformedTransportAndUserOnlyLegacyPayloadBeforePersistence() {
        val original = fixture()
        val invalid =
            listOf(
                original.replace("message_mentions_created.v1", "message_created.v1"),
                original.replace("\"recipients\"", "\"recipient_user_ids\""),
                original.replace("\"sequence\": \"7\"", "\"sequence\": 7"),
                original.replace("\"sequence\": \"7\"", "\"sequence\": \"07\""),
                original.replace("\"sequence\": \"7\"", "\"sequence\": \"0\""),
                original.replace("\"sequence\": \"7\"", "\"sequence\": \"9223372036854775808\""),
                original.replace("\"sequence\": \"7\"", "\"sequence\": \"7\", \"sequence\": \"8\""),
                original.replace("2026-11-08T12:00:00Z", "2026-11-08T12:00:00+00:00"),
                original.replace(USER.toString(), "not-a-uuid"),
                original + " {}",
                " ".repeat(256 * 1024 + 1),
            )
        val consumer = consumer { error("Invalid event reached persistence") }
        invalid.forEach {
            assertFailsWith<AmqpRejectAndDontRequeueException> {
                consumer.consume(it.toByteArray())
            }
        }
    }

    @Test
    fun audienceBoundsAndIdentityUniquenessAreEnforced() {
        fun payload(recipients: List<MentionRecipient>) =
            MessageMentionsCreatedPayload(SERVER, CHANNEL, USER, 7, recipients)
        val recipient = MentionRecipient(USER, MEMBERSHIP)
        assertFailsWith<IllegalArgumentException> { payload(emptyList()) }
        assertFailsWith<IllegalArgumentException> { payload(listOf(recipient, recipient)) }
        assertFailsWith<IllegalArgumentException> {
            payload(listOf(recipient, MentionRecipient(java.util.UUID.randomUUID(), MEMBERSHIP)))
        }
        assertFailsWith<IllegalArgumentException> {
            payload(
                List(1001) {
                    MentionRecipient(java.util.UUID.randomUUID(), java.util.UUID.randomUUID())
                }
            )
        }
        assertEquals(
            1000,
            payload(
                    List(1000) {
                        MentionRecipient(java.util.UUID.randomUUID(), java.util.UUID.randomUUID())
                    }
                )
                .recipients
                .size,
        )
    }

    @Test
    fun onlyLagAndCapacitySurviveExhaustedListenerRetries() {
        val recoverer = UnreadCapacityRequeueRecoverer()
        listOf(MentionProjectionLagException(), UnreadPublicationCapacityException("full"))
            .forEach { failure ->
                assertFailsWith<ImmediateRequeueAmqpException> {
                    recoverer.recover(Message(byteArrayOf()), RuntimeException(failure))
                }
            }
        val rejected =
            assertFailsWith<org.springframework.amqp.listener.ListenerExecutionFailedException> {
                recoverer.recover(Message(byteArrayOf()), MentionIdentityConflictException())
            }
        assertIs<AmqpRejectAndDontRequeueException>(rejected.cause)
        assertTrue(
            ChannelActivityRetryPolicy().delaysFor(MentionIdentityConflictException()).isEmpty()
        )
        assertEquals(
            3,
            ChannelActivityRetryPolicy().delaysFor(MentionProjectionLagException()).size,
        )
        assertFailsWith<AmqpRejectAndDontRequeueException> {
            consumer { throw MentionIdentityConflictException() }.consume(fixture().toByteArray())
        }
        assertFailsWith<MentionProjectionLagException> {
            consumer { throw MentionProjectionLagException() }.consume(fixture().toByteArray())
        }
    }

    private fun consumer(record: (MessageMentionsCreatedPayload) -> Int): MessageMentionsConsumer {
        val builder = JsonMapper.builder().findAndAddModules()
        JacksonConfiguration().strictJsonMapperCustomizer().customize(builder)
        return MessageMentionsConsumer(
            builder.build(),
            MessageMentions(MessageMentionsStore { event -> record(event.payload) }),
        )
    }

    private fun fixture() =
        checkNotNull(javaClass.getResource("/contracts/dis-368/message-mentions-created.json"))
            .readText()
}
