package org.discordia.notifications.messaging

import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageDeliveryMode
import org.springframework.amqp.rabbit.connection.CorrelationData
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.transaction.support.TransactionSynchronizationManager
import tools.jackson.databind.json.JsonMapper

/** The cue names recipients and nothing else, waits for the commit and never fails its caller. */
class RabbitHistoryLiveCuesTests {
    private val mapper = JsonMapper.builder().build()

    private class Sent(val exchange: String?, val routingKey: String?, val message: Message)

    private class RecordingTemplate(private val failure: RuntimeException? = null) :
        RabbitTemplate() {
        val sent = mutableListOf<Sent>()

        override fun send(
            exchange: String?,
            routingKey: String?,
            message: Message,
            correlationData: CorrelationData?,
        ) {
            failure?.let { throw it }
            sent += Sent(exchange, routingKey, message)
        }
    }

    @AfterEach
    fun clearSynchronization() {
        if (TransactionSynchronizationManager.isSynchronizationActive())
            TransactionSynchronizationManager.clearSynchronization()
    }

    @Test
    fun publishesAContentFreeCueToTheSharedEventsExchange() {
        val template = RecordingTemplate()
        val user = UUID.randomUUID()
        RabbitHistoryLiveCues(template, mapper).historyChanged(listOf(user, user))

        val sent = template.sent.single()
        assertEquals("discordia.events", sent.exchange)
        assertEquals("notifications.live_dispatch.v1", sent.routingKey)
        assertEquals(
            MessageDeliveryMode.NON_PERSISTENT,
            sent.message.messageProperties.deliveryMode,
        )
        val event = mapper.readTree(sent.message.body)
        assertEquals("notifications.live_dispatch.v1", event["type"].asString())
        assertEquals(setOf("id", "type", "occurred_at", "payload"), event.propertyNames().toSet())
        val payload = event["payload"]
        assertEquals("notification.history.changed", payload["event"].asString())
        assertEquals("users", payload["audience"]["kind"].asString())
        val recipients = payload["audience"]["user_ids"]
        assertEquals(
            listOf(user.toString()),
            (0 until recipients.size()).map { recipients[it].asString() },
        )
        assertTrue(payload["data"].isEmpty)
    }

    @Test
    fun waitsForTheCommitAndAnnouncesNothingAfterARollback() {
        val template = RecordingTemplate()
        val cues = RabbitHistoryLiveCues(template, mapper)

        TransactionSynchronizationManager.initSynchronization()
        cues.historyChanged(listOf(UUID.randomUUID()))
        assertTrue(template.sent.isEmpty())
        TransactionSynchronizationManager.getSynchronizations().forEach { it.afterCommit() }
        assertEquals(1, template.sent.size)
        TransactionSynchronizationManager.clearSynchronization()

        TransactionSynchronizationManager.initSynchronization()
        cues.historyChanged(listOf(UUID.randomUUID()))
        TransactionSynchronizationManager.getSynchronizations().forEach {
            it.afterCompletion(
                org.springframework.transaction.support.TransactionSynchronization
                    .STATUS_ROLLED_BACK
            )
        }
        assertEquals(1, template.sent.size)
    }

    @Test
    fun splitsLargeAudiencesAndSendsNothingForAnEmptyOne() {
        val template = RecordingTemplate()
        val cues = RabbitHistoryLiveCues(template, mapper)
        cues.historyChanged(emptyList())
        assertTrue(template.sent.isEmpty())
        cues.historyChanged(List(45) { UUID.randomUUID() })
        assertEquals(
            listOf(20, 20, 5),
            template.sent.map {
                mapper.readTree(it.message.body)["payload"]["audience"]["user_ids"].size()
            },
        )
    }

    @Test
    fun aBrokerFailureNeverReachesTheCaller() {
        val template = RecordingTemplate(IllegalStateException("test-only"))
        RabbitHistoryLiveCues(template, mapper).historyChanged(listOf(UUID.randomUUID()))
        assertTrue(template.sent.isEmpty())
    }
}
