package org.discordia.notifications.messaging

import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.discordia.notifications.application.ServerDeletionAcknowledgement
import org.discordia.notifications.config.AmqpTopology
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.contract.EventEnvelope
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.ServerStateDeletedPayload
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyString
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.ReturnedMessage
import org.springframework.amqp.rabbit.connection.CorrelationData
import org.springframework.amqp.rabbit.core.RabbitTemplate
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.json.JsonMapper

@Timeout(value = 5, unit = TimeUnit.SECONDS)
class RabbitServerStateDeletedPublisherTests {
    private val mapper =
        JsonMapper.builder()
            .findAndAddModules()
            .also { JacksonConfiguration().strictJsonMapperCustomizer().customize(it) }
            .build()
    private val acknowledgement =
        ServerDeletionAcknowledgement(
            eventId = UUID.randomUUID(),
            sourceEventId = UUID.randomUUID(),
            serverId = UUID.randomUUID(),
            completedAt = Instant.parse("2025-01-02T03:04:05Z"),
        )

    @Test
    fun ackWithoutReturnPublishesCanonicalJsonWithStableIdentity() {
        val template = template { correlation, message ->
            assertEquals("application/json", message.messageProperties.contentType)
            assertEquals(acknowledgement.eventId.toString(), message.messageProperties.messageId)
            val event = mapper.readValue(message.body, ACK_TYPE)
            assertEquals(EventTypes.SERVER_STATE_DELETED, event.type)
            assertEquals(acknowledgement.eventId, event.id)
            assertEquals(acknowledgement.sourceEventId, event.payload.sourceEventId)
            assertEquals(acknowledgement.serverId, event.payload.serverId)
            correlation.future.complete(CorrelationData.Confirm(true, null))
        }

        assertTrue(RabbitServerStateDeletedPublisher(template, mapper).publish(acknowledgement))
    }

    @Test
    fun nackReturnAndExceptionalConfirmRemainPending() {
        val nack = template { correlation, _ ->
            correlation.future.complete(CorrelationData.Confirm(false, "synthetic nack"))
        }
        assertFalse(RabbitServerStateDeletedPublisher(nack, mapper).publish(acknowledgement))

        val returned = template { correlation, message ->
            correlation.setReturned(
                ReturnedMessage(
                    message,
                    312,
                    "NO_ROUTE",
                    AmqpTopology.EVENTS_EXCHANGE,
                    EventTypes.SERVER_STATE_DELETED,
                )
            )
            correlation.future.complete(CorrelationData.Confirm(true, null))
        }
        assertFalse(RabbitServerStateDeletedPublisher(returned, mapper).publish(acknowledgement))

        val failed = template { correlation, _ ->
            correlation.future.completeExceptionally(IllegalStateException("transport failure"))
        }
        assertFalse(RabbitServerStateDeletedPublisher(failed, mapper).publish(acknowledgement))
    }

    private fun template(outcome: (CorrelationData, Message) -> Unit): RabbitTemplate {
        val template = mock(RabbitTemplate::class.java)
        doAnswer { invocation ->
                assertEquals(AmqpTopology.EVENTS_EXCHANGE, invocation.getArgument<String>(0))
                assertEquals(EventTypes.SERVER_STATE_DELETED, invocation.getArgument<String>(1))
                outcome(invocation.getArgument(3), invocation.getArgument(2))
                null
            }
            .`when`(template)
            .send(
                anyString(),
                anyString(),
                any(Message::class.java),
                any(CorrelationData::class.java),
            )
        return template
    }

    private companion object {
        val ACK_TYPE = object : TypeReference<EventEnvelope<ServerStateDeletedPayload>>() {}
    }
}
