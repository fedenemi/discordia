package org.discordia.notifications.observability

import org.aopalliance.intercept.MethodInterceptor
import org.aopalliance.intercept.MethodInvocation
import org.slf4j.LoggerFactory
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessagePostProcessor
import org.springframework.amqp.rabbit.config.AbstractRabbitListenerContainerFactory
import org.springframework.beans.factory.config.BeanPostProcessor

/**
 * Copies the bound request id to the AMQP `correlation_id` property of a message published while
 * that id is bound. The JSON event envelope is not touched, and a publisher's own value is kept.
 */
class CorrelationIdMessagePostProcessor : MessagePostProcessor {
    override fun postProcessMessage(message: Message): Message {
        val properties = message.messageProperties
        if (properties.correlationId == null) {
            RequestCorrelation.current()?.let { properties.correlationId = it }
        }
        return message
    }
}

/**
 * Binds a delivery's AMQP `correlation_id` as the request id while the listener, including its
 * retries, handles the delivery. A missing or unsafe value binds nothing.
 */
class CorrelationIdListenerAdvice : MethodInterceptor {
    override fun invoke(invocation: MethodInvocation): Any? {
        val message = invocation.arguments.firstNotNullOfOrNull { it as? Message }
        val correlationId = message?.messageProperties?.correlationId
        if (correlationId == null || !RequestCorrelation.isValid(correlationId)) {
            return handle(invocation, message)
        }
        return RequestCorrelation.bound(correlationId) { handle(invocation, message) }
    }

    private fun handle(invocation: MethodInvocation, message: Message?): Any? {
        val queue = message?.messageProperties?.consumerQueue
        try {
            return invocation.proceed().also {
                log.debug("Event delivery handled: queue={}", queue)
            }
        } catch (failure: Throwable) {
            log.debug(
                "Event delivery not handled: queue={} failure={}",
                queue,
                failure.javaClass.simpleName,
            )
            throw failure
        }
    }

    private companion object {
        private val log = LoggerFactory.getLogger(CorrelationIdListenerAdvice::class.java)
    }
}

/**
 * Puts [CorrelationIdListenerAdvice] in front of the advice chain of every RabbitMQ listener
 * container factory, and turns on Spring AMQP's own observation of deliveries when tracing runs.
 *
 * Each messaging configuration builds its own factory; doing this in one place means a new listener
 * cannot be added without correlation.
 */
class RabbitListenerObservabilityPostProcessor(private val tracingEnabled: Boolean) :
    BeanPostProcessor {
    private val advice = CorrelationIdListenerAdvice()

    override fun postProcessAfterInitialization(bean: Any, beanName: String): Any {
        if (bean is AbstractRabbitListenerContainerFactory<*>) {
            bean.setAdviceChain(advice, *(bean.adviceChain ?: emptyArray()))
            if (tracingEnabled) bean.setObservationEnabled(true)
        }
        return bean
    }
}
