package org.discordia.notifications.messaging

import org.discordia.notifications.application.PermanentRecoveryEmailException
import org.discordia.notifications.application.RecoveryEmailHandler
import org.discordia.notifications.application.RecoveryEmailOutcome
import org.discordia.notifications.application.WorkSignal
import org.discordia.notifications.config.RecoveryEmailTopology
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.PasswordRecoveryRequestedEvent
import org.springframework.amqp.AmqpRejectAndDontRequeueException
import org.springframework.amqp.rabbit.annotation.RabbitListener
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component
import tools.jackson.core.type.TypeReference
import tools.jackson.databind.ObjectMapper

/** RabbitMQ boundary that validates recovery work before application processing. */
@Component
@Profile("!migration")
@ConditionalOnProperty(
    prefix = "discordia.recovery-email",
    name = ["enabled"],
    havingValue = "true",
)
class RecoveryEmailConsumer(
    private val objectMapper: ObjectMapper,
    private val handler: RecoveryEmailHandler,
    private val work: WorkSignal = WorkSignal(),
) {

    /**
     * Listener entry point; terminal work found now is dead-lettered, while later retry outcomes
     * stay in PostgreSQL because this broker delivery has already been acknowledged.
     */
    @RabbitListener(
        id = RecoveryEmailTopology.LISTENER_ID,
        queues = [RecoveryEmailTopology.QUEUE],
        containerFactory = "recoveryEmailListenerContainerFactory",
    )
    fun consumeMessage(body: ByteArray) {
        try {
            consume(body)
        } finally {
            // Handling may have queued background work; let its worker look now.
            work.signal()
        }
    }

    /** Parses and dispatches one event, translating permanent work to explicit broker rejection. */
    fun consume(body: ByteArray): RecoveryEmailOutcome {
        val event = parse(body)
        return try {
            handler.handle(event)
        } catch (failure: PermanentRecoveryEmailException) {
            throw AmqpRejectAndDontRequeueException(
                "Permanent recovery email processing failure",
                failure,
            )
        }
    }

    /** Applies the exact generic event type so malformed bearer work never reaches persistence. */
    private fun parse(body: ByteArray): PasswordRecoveryRequestedEvent =
        try {
            val event =
                requireNotNull(objectMapper.readValue(body, RECOVERY_EVENT_TYPE)) {
                    "Event envelope must not be null"
                }
            require(event.type == EventTypes.PASSWORD_RECOVERY_REQUESTED) {
                "Unexpected recovery event type"
            }
            event
        } catch (failure: Exception) {
            throw AmqpRejectAndDontRequeueException(
                "Malformed or incompatible recovery email event",
                failure,
            )
        }

    private companion object {
        /** Preserves the event payload generic type during Jackson deserialization. */
        private val RECOVERY_EVENT_TYPE =
            object : TypeReference<PasswordRecoveryRequestedEvent>() {}
    }
}
