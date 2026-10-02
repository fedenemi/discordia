package org.discordia.notifications.messaging

import java.util.concurrent.TimeUnit
import org.discordia.notifications.application.PendingUnreadPublication
import org.discordia.notifications.application.UnreadPublicationPublisher
import org.discordia.notifications.application.UnreadPublishResult
import org.discordia.notifications.config.UnreadPublicationTopology
import org.discordia.notifications.contract.UnreadChangedEvent
import org.discordia.notifications.contract.UnreadChangedPayload
import org.discordia.notifications.contract.UnreadCheckpointEvent
import org.discordia.notifications.contract.UnreadEventCodec
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageDeliveryMode
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.rabbit.connection.CorrelationData
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/**
 * Publishes persistent unread metadata and waits for RabbitMQ's correlated routing confirmation.
 *
 * `mandatory` routing comes from the shared, already-configured RabbitTemplate. Only an ACK with no
 * return is a routed success; the specific `NO_ROUTE` return is an allowed absence of active
 * Communications queues. Nacks, other returns, timeouts, and transport uncertainty remain
 * retryable. The broker never receives message bodies, unread values, or credentials.
 */
@Component
@Profile("!migration")
class RabbitUnreadPublicationPublisher(
    private val rabbitTemplate: RabbitTemplate,
    private val codec: UnreadEventCodec,
) : UnreadPublicationPublisher {

    /** Publishes the stable UUID and revision currently stored for one coalesced scope. */
    override fun publishChanged(publication: PendingUnreadPublication): UnreadPublishResult {
        val bytes =
            try {
                codec.encodeChanged(
                    UnreadChangedEvent(
                        id = publication.publicationId,
                        type = CHANGED_TYPE,
                        occurredAt = publication.occurredAt,
                        payload =
                            UnreadChangedPayload(
                                change = publication.scope.change,
                                serverId = publication.scope.serverId,
                                scopeEpoch = publication.scopeEpoch,
                                scopeRevision = publication.scopeRevision,
                                channelId = publication.scope.channelId,
                                recipientUserId = publication.scope.recipientUserId,
                                membershipId = publication.scope.membershipId,
                            ),
                    )
                )
            } catch (_: Exception) {
                return UnreadPublishResult.PERMANENT_SERIALIZATION_FAILURE
            }
        return send(
            routingKey = UnreadPublicationTopology.CHANGED_ROUTING_KEY,
            messageId = publication.publicationId.toString(),
            body = bytes,
        )
    }

    /** Publishes one stable `(publisher_epoch, heartbeat_seq)` checkpoint. */
    override fun publishCheckpoint(checkpoint: UnreadCheckpointEvent): UnreadPublishResult {
        val bytes =
            try {
                codec.encodeCheckpoint(checkpoint)
            } catch (_: Exception) {
                return UnreadPublishResult.PERMANENT_SERIALIZATION_FAILURE
            }
        return send(
            routingKey = UnreadPublicationTopology.CHECKPOINT_ROUTING_KEY,
            messageId = checkpoint.id.toString(),
            body = bytes,
        )
    }

    private fun send(routingKey: String, messageId: String, body: ByteArray): UnreadPublishResult {
        val properties =
            MessageProperties().also {
                it.contentType = MessageProperties.CONTENT_TYPE_JSON
                it.deliveryMode = MessageDeliveryMode.PERSISTENT
                it.messageId = messageId
            }
        val message = Message(body, properties)
        val correlation = CorrelationData()
        return try {
            rabbitTemplate.send(
                UnreadPublicationTopology.EXCHANGE,
                routingKey,
                message,
                correlation,
            )
            val confirm = correlation.future.get(CONFIRM_DEADLINE_MILLIS, TimeUnit.MILLISECONDS)
            if (!confirm.ack) return UnreadPublishResult.RETRYABLE_FAILURE
            val returned = correlation.returned ?: return UnreadPublishResult.CONFIRMED
            if (
                returned.replyCode == NO_ROUTE_REPLY_CODE &&
                    returned.replyText == NO_ROUTE_REPLY_TEXT &&
                    returned.exchange == UnreadPublicationTopology.EXCHANGE &&
                    returned.routingKey == routingKey
            ) {
                UnreadPublishResult.NO_ROUTE
            } else {
                UnreadPublishResult.RETRYABLE_FAILURE
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            UnreadPublishResult.RETRYABLE_FAILURE
        } catch (_: Exception) {
            UnreadPublishResult.RETRYABLE_FAILURE
        }
    }

    private companion object {
        const val CHANGED_TYPE = "notifications.unread.changed.v1"
        const val CONFIRM_DEADLINE_MILLIS = 2_000L
        const val NO_ROUTE_REPLY_CODE = 312
        const val NO_ROUTE_REPLY_TEXT = "NO_ROUTE"
    }
}
