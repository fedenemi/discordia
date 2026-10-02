package org.discordia.testconfig

import org.springframework.amqp.rabbit.annotation.RabbitListenerConfigurer
import org.springframework.amqp.rabbit.config.SimpleRabbitListenerContainerFactory
import org.springframework.amqp.rabbit.listener.RabbitListenerEndpointRegistry
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.beans.factory.config.BeanPostProcessor
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Primary

/**
 * Keeps HTTP, persistence, and JSON fixtures independent of a local RabbitMQ broker.
 *
 * The service's custom factories bypass Boot's listener property configuration. Disable their
 * startup before listener endpoints create containers; stopping containers after context refresh
 * would already have attempted broker authentication. A disabled registry also suppresses explicit
 * starts when Spring reuses a stopped, cached context: those starts bypass factory autoStartup.
 * Only non-AMQP fixtures import this class; container registration and cleanup remain real.
 */
@TestConfiguration(proxyBeanMethods = false)
class DisabledRabbitListenersTestConfiguration {
    @Bean
    @Primary
    fun disabledRabbitListenerEndpointRegistry(): RabbitListenerEndpointRegistry =
        object : RabbitListenerEndpointRegistry() {
            override fun isAutoStartup(): Boolean = false

            /**
             * Suppresses both refresh-time starts and explicit cached-context lifecycle restarts.
             */
            override fun start() {}
        }

    @Bean
    fun disabledRabbitListenerConfigurer(
        @Qualifier("disabledRabbitListenerEndpointRegistry")
        registry: RabbitListenerEndpointRegistry
    ): RabbitListenerConfigurer = RabbitListenerConfigurer { registrar ->
        registrar.setEndpointRegistry(registry)
    }

    companion object {
        @Bean
        @JvmStatic
        fun disableRabbitListenerStartup(): BeanPostProcessor =
            object : BeanPostProcessor {
                override fun postProcessBeforeInitialization(bean: Any, beanName: String): Any {
                    if (bean is SimpleRabbitListenerContainerFactory) bean.setAutoStartup(false)
                    return bean
                }
            }
    }
}
