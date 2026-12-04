package org.discordia.notifications.observability

import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertSame
import org.aopalliance.aop.Advice
import org.aopalliance.intercept.MethodInterceptor
import org.aopalliance.intercept.MethodInvocation
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.slf4j.MDC
import org.springframework.amqp.core.Message
import org.springframework.amqp.core.MessageProperties
import org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory
import org.springframework.amqp.rabbit.core.RabbitTemplate
import org.springframework.test.util.ReflectionTestUtils

class AmqpCorrelationTests {
    private val advice = CorrelationIdListenerAdvice()

    @AfterEach
    fun clearContext() {
        MDC.clear()
    }

    @Test
    fun aPublishInsideARequestCarriesTheRequestIdAsCorrelationId() {
        val published =
            RequestCorrelation.bound("gw-0123456789abcdef") {
                CorrelationIdMessagePostProcessor().postProcessMessage(message(null))
            }

        assertEquals("gw-0123456789abcdef", published.messageProperties.correlationId)
        assertEquals("""{"id":"1"}""", String(published.body))
    }

    @Test
    fun aPublishOutsideARequestOrWithItsOwnCorrelationIdIsLeftAlone() {
        val processor = CorrelationIdMessagePostProcessor()

        assertNull(processor.postProcessMessage(message(null)).messageProperties.correlationId)
        val own =
            RequestCorrelation.bound("gw-0123456789abcdef") {
                processor.postProcessMessage(message("publisher-12345678"))
            }
        assertEquals("publisher-12345678", own.messageProperties.correlationId)
    }

    @Test
    fun theTemplateCustomizerRegistersThePostProcessor() {
        val template = RabbitTemplate()

        ObservabilityConfiguration().correlationIdRabbitTemplateCustomizer().customize(template)

        assertEquals(
            listOf(CorrelationIdMessagePostProcessor::class),
            template.beforePublishPostProcessors.orEmpty().map { it::class },
        )
    }

    @Test
    fun aDeliveryBindsItsCorrelationIdOnlyWhileTheListenerRuns() {
        var bound: String? = null

        val result = advice.invoke(invocation(message("gw-0123456789abcdef")) { bound = current() })

        assertEquals("handled", result)
        assertEquals("gw-0123456789abcdef", bound)
        assertNull(current())
    }

    @Test
    fun aMissingOrUnsafeCorrelationIdBindsNothing() {
        listOf(null, "short", "has space 12345", "line\nbreak-12345").forEach { correlationId ->
            var bound: String? = "unset"

            advice.invoke(invocation(message(correlationId)) { bound = current() })

            assertNull(bound, "correlation id: $correlationId")
        }
    }

    @Test
    fun aFailingListenerStillClearsTheBoundId() {
        assertFailsWith<IllegalStateException> {
            advice.invoke(invocation(message("gw-0123456789abcdef")) { error("listener failed") })
        }

        assertNull(current())
    }

    @Test
    fun everyListenerFactoryGetsTheAdviceBeforeItsOwnAdvices() {
        val retry = MethodInterceptor { it.proceed() }
        val factory = SimpleRabbitListenerContainerFactory().also { it.setAdviceChain(retry) }
        val bare = SimpleRabbitListenerContainerFactory()
        val processor = RabbitListenerObservabilityPostProcessor(tracingEnabled = false)

        assertSame(factory, processor.postProcessAfterInitialization(factory, "factory"))
        processor.postProcessAfterInitialization(bare, "bare")

        val chain: Array<Advice> = factory.adviceChain!!
        assertEquals(2, chain.size)
        assertEquals(CorrelationIdListenerAdvice::class, chain[0]::class)
        assertSame(retry, chain[1])
        assertEquals(1, bare.adviceChain!!.size)
        assertNull(ReflectionTestUtils.getField(factory, "observationEnabled"))
    }

    @Test
    fun deliveriesAreObservedOnlyWhenTracingRuns() {
        val factory = SimpleRabbitListenerContainerFactory()

        RabbitListenerObservabilityPostProcessor(tracingEnabled = true)
            .postProcessAfterInitialization(factory, "factory")

        assertEquals(true, ReflectionTestUtils.getField(factory, "observationEnabled"))
        val other = Any()
        assertSame(
            other,
            RabbitListenerObservabilityPostProcessor(true)
                .postProcessAfterInitialization(other, "other"),
        )
    }

    private fun current(): String? = RequestCorrelation.current()

    private fun message(correlationId: String?): Message =
        Message(
            """{"id":"1"}""".toByteArray(),
            MessageProperties().also { properties ->
                properties.correlationId = correlationId
                properties.consumerQueue = "notifications.fixture"
            },
        )

    /** Mirrors the container's `invokeListener(channel, message)` join point. */
    private fun invocation(message: Message, listener: () -> Unit): MethodInvocation =
        object : MethodInvocation {
            override fun getArguments(): Array<Any?> = arrayOf(null, message)

            override fun proceed(): Any {
                listener()
                return "handled"
            }

            override fun getMethod() = throw UnsupportedOperationException()

            override fun getThis(): Any? = null

            override fun getStaticPart() = throw UnsupportedOperationException()
        }
}
