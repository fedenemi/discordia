package org.discordia.notifications.messaging

import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.discordia.notifications.SERVER
import org.discordia.notifications.TIME
import org.discordia.notifications.activityScope
import org.discordia.notifications.application.PendingUnreadPublication
import org.discordia.notifications.application.UnreadPublishResult
import org.discordia.notifications.config.JacksonConfiguration
import org.discordia.notifications.contract.UnreadEventCodec
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyString
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.mock
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageDeliveryMode
import org.springframework.amqp.core.ReturnedMessage
import org.springframework.amqp.rabbit.connection.CorrelationData
import org.springframework.amqp.rabbit.core.RabbitTemplate
import tools.jackson.databind.json.JsonMapper

/** Correlation outcomes that a real broker cannot deterministically delay or reorder on demand. */
@Timeout(value = 5, unit = TimeUnit.SECONDS)
class UnreadPublicationRabbitAdapterTests {
    private val work =
        PendingUnreadPublication(activityScope(), UUID.randomUUID(), 1, UUID.randomUUID(), TIME)
    private val codec =
        UnreadEventCodec(
            JsonMapper.builder()
                .findAndAddModules()
                .also { JacksonConfiguration().strictJsonMapperCustomizer().customize(it) }
                .build()
        )

    @Test
    fun ackWithoutReturnPublishesPersistentJsonUsingExactExchangeRoutingKeyAndStableId() {
        val template = template { correlation, message ->
            assertEquals(MessageDeliveryMode.PERSISTENT, message.messageProperties.deliveryMode)
            assertEquals("application/json", message.messageProperties.contentType)
            assertEquals(work.publicationId.toString(), message.messageProperties.messageId)
            val event = codec.decodeChanged(message.body)
            assertEquals(SERVER, event.payload.serverId)
            assertEquals(work.publicationId, event.id)
            assertEquals(work.scopeEpoch, event.payload.scopeEpoch)
            assertEquals(work.scopeRevision, event.payload.scopeRevision)
            correlation.future.complete(CorrelationData.Confirm(true, null))
        }
        assertEquals(
            UnreadPublishResult.CONFIRMED,
            RabbitUnreadPublicationPublisher(template, codec).publishChanged(work),
        )
    }

    @Test
    fun onlyAckWithSpecificNoRouteReturnIsAnAllowedNoRecipientResult() {
        listOf(
                Triple(312, "NO_ROUTE: no queue is bound", UnreadPublishResult.NO_ROUTE),
                Triple(313, "NO_CONSUMERS", UnreadPublishResult.RETRYABLE_FAILURE),
            )
            .forEach { (code, replyText, expected) ->
                val template = template { correlation, message ->
                    correlation.setReturned(
                        ReturnedMessage(
                            message,
                            code,
                            replyText,
                            "discordia.notifications.unread",
                            "notifications.unread.changed.v1",
                        )
                    )
                    correlation.future.complete(CorrelationData.Confirm(true, null))
                }
                assertEquals(
                    expected,
                    RabbitUnreadPublicationPublisher(template, codec).publishChanged(work),
                )
            }
        val nack = template { correlation, message ->
            correlation.setReturned(
                ReturnedMessage(
                    message,
                    312,
                    "NO_ROUTE",
                    "discordia.notifications.unread",
                    "notifications.unread.changed.v1",
                )
            )
            correlation.future.complete(CorrelationData.Confirm(false, "synthetic nack"))
        }
        assertEquals(
            UnreadPublishResult.RETRYABLE_FAILURE,
            RabbitUnreadPublicationPublisher(nack, codec).publishChanged(work),
        )
    }

    @Test
    fun confirmTimeoutReturnsRetryableWithinTheTwoSecondDeadline() {
        val adapter = RabbitUnreadPublicationPublisher(template { _, _ -> }, codec)
        val started = System.nanoTime()
        assertEquals(UnreadPublishResult.RETRYABLE_FAILURE, adapter.publishChanged(work))
        val elapsed = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)
        assertTrue(elapsed in 1900..3000, "confirm deadline elapsed $elapsed ms")
    }

    @Test
    fun exceptionalConfirmFutureAndNackRemainRetryable() {
        val failed = template { correlation, _ ->
            correlation.future.completeExceptionally(
                IllegalStateException("synthetic transport uncertainty")
            )
        }
        assertEquals(
            UnreadPublishResult.RETRYABLE_FAILURE,
            RabbitUnreadPublicationPublisher(failed, codec).publishChanged(work),
        )
        val nack = template { correlation, _ ->
            correlation.future.complete(CorrelationData.Confirm(false, "synthetic queue full"))
        }
        assertEquals(
            UnreadPublishResult.RETRYABLE_FAILURE,
            RabbitUnreadPublicationPublisher(nack, codec).publishChanged(work),
        )
    }

    private fun template(outcome: (CorrelationData, Message) -> Unit): RabbitTemplate {
        val template = mock(RabbitTemplate::class.java)
        doAnswer { invocation ->
                assertEquals("discordia.notifications.unread", invocation.getArgument<String>(0))
                assertEquals("notifications.unread.changed.v1", invocation.getArgument<String>(1))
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
}
