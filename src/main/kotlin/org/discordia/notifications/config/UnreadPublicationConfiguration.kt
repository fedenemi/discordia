package org.discordia.notifications.config

import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit
import org.discordia.notifications.application.UnreadPublicationPublisher
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.application.UnreadPublicationWorker
import org.discordia.notifications.contract.UnreadEventCodec
import org.slf4j.LoggerFactory
import org.springframework.amqp.core.TopicExchange
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import tools.jackson.databind.ObjectMapper

/** Runtime wiring for the durable unread outbox and its optional single-process publisher. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@EnableConfigurationProperties(UnreadLiveProperties::class)
class UnreadPublicationConfiguration {

    /** Declares the durable topic exchange without declaring a queue owned by another service. */
    @Bean
    fun unreadPublicationExchange(): TopicExchange =
        TopicExchange(UnreadPublicationTopology.EXCHANGE, true, false)

    /** Shares Boot's configured mapper with the strict versioned wire codec. */
    @Bean
    fun unreadEventCodec(objectMapper: ObjectMapper): UnreadEventCodec =
        UnreadEventCodec(objectMapper)

    /** Exposes the coordinator even when broker publication is disabled for local verification. */
    @Bean
    fun unreadPublicationWorker(
        store: UnreadPublicationStore,
        publisher: UnreadPublicationPublisher,
        properties: UnreadLiveProperties,
    ): UnreadPublicationWorker =
        UnreadPublicationWorker(store, publisher, enabled = properties.enabled)

    /** Starts the publisher only when explicitly enabled; outbox writes stay enabled regardless. */
    @Bean(initMethod = "start", destroyMethod = "close")
    @ConditionalOnProperty(
        prefix = "discordia.unread-live",
        name = ["enabled"],
        havingValue = "true",
    )
    fun unreadPublicationRuntime(worker: UnreadPublicationWorker): UnreadPublicationRuntime =
        UnreadPublicationRuntime(worker)
}

/**
 * One bounded daemon loop owns publication and releases its reserved database session on shutdown.
 */
class UnreadPublicationRuntime(private val worker: UnreadPublicationWorker) : AutoCloseable {
    private val monitor = Any()
    private var executor: ScheduledExecutorService? = null
    private var closed = false

    fun start() {
        synchronized(monitor) {
            if (closed || executor != null) return
            val scheduler = Executors.newSingleThreadScheduledExecutor { task ->
                Thread(task, "unread-publication").also { it.isDaemon = true }
            }
            executor = scheduler
            scheduler.scheduleWithFixedDelay(
                ::runSafely,
                INITIAL_DELAY_MILLIS,
                SCAN_INTERVAL_MILLIS,
                TimeUnit.MILLISECONDS,
            )
        }
    }

    override fun close() {
        val scheduler =
            synchronized(monitor) {
                if (closed) return
                closed = true
                executor.also { executor = null }
            }
        scheduler?.shutdown()
        try {
            if (
                scheduler != null &&
                    !scheduler.awaitTermination(SHUTDOWN_WAIT_SECONDS, TimeUnit.SECONDS)
            ) {
                scheduler.shutdownNow()
                scheduler.awaitTermination(SHUTDOWN_WAIT_SECONDS, TimeUnit.SECONDS)
            }
        } catch (_: InterruptedException) {
            scheduler?.shutdownNow()
            Thread.currentThread().interrupt()
        } finally {
            worker.close()
        }
    }

    private fun runSafely() {
        try {
            worker.runOnce()
        } catch (_: Exception) {
            // Do not log broker payloads, connection details, or database error text.
            logger.warn("Unread publication scan failed; the durable outbox will be retried")
        }
    }

    private companion object {
        const val INITIAL_DELAY_MILLIS = 0L
        const val SCAN_INTERVAL_MILLIS = 250L
        const val SHUTDOWN_WAIT_SECONDS = 3L
        val logger = LoggerFactory.getLogger(UnreadPublicationRuntime::class.java)
    }
}
