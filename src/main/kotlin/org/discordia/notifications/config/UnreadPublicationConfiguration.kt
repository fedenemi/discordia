package org.discordia.notifications.config

import org.discordia.notifications.application.UnreadPublicationPublisher
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.application.UnreadPublicationWake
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
    fun unreadPublicationRuntime(
        worker: UnreadPublicationWorker,
        wake: UnreadPublicationWake,
    ): UnreadPublicationRuntime = UnreadPublicationRuntime(worker, wake)
}

/**
 * One daemon thread owns publication and releases its reserved database session on shutdown.
 *
 * The thread no longer scans the outbox on a fixed 250 ms delay. It publishes while there is work,
 * then sleeps until a writer in this process commits a publication ([UnreadPublicationWake]) or the
 * worker's next timed step is due. A burst therefore drains without pauses between scopes, and an
 * idle service touches the database only for the two-second checkpoint the contract requires. After
 * a failed scan it waits before trying again so a broken dependency is not hammered.
 */
class UnreadPublicationRuntime(
    private val worker: UnreadPublicationWorker,
    private val wake: UnreadPublicationWake,
) : AutoCloseable {
    private val monitor = Any()
    private var thread: Thread? = null
    @Volatile private var closed = false

    fun start() {
        synchronized(monitor) {
            if (closed || thread != null) return
            thread =
                Thread(::run, "unread-publication").also {
                    it.isDaemon = true
                    it.start()
                }
        }
    }

    override fun close() {
        val running =
            synchronized(monitor) {
                if (closed) return
                closed = true
                thread.also { thread = null }
            }
        wake.signal()
        try {
            running?.join(SHUTDOWN_WAIT_MILLIS)
            if (running?.isAlive == true) {
                running.interrupt()
                running.join(SHUTDOWN_WAIT_MILLIS)
            }
        } catch (_: InterruptedException) {
            running?.interrupt()
            Thread.currentThread().interrupt()
        } finally {
            worker.close()
        }
    }

    private fun run() {
        while (!closed) {
            val moreMayBeWaiting = runSafely()
            if (closed) return
            if (moreMayBeWaiting == true) continue
            try {
                wake.await(
                    if (moreMayBeWaiting == null) FAILURE_WAIT_MILLIS
                    else worker.millisUntilTimedWork()
                )
            } catch (_: InterruptedException) {
                return
            }
        }
    }

    /** Null means the scan failed; the durable outbox keeps the work for the next attempt. */
    private fun runSafely(): Boolean? =
        try {
            worker.runOnce()
        } catch (_: Exception) {
            // Do not log broker payloads, connection details, or database error text.
            logger.warn("Unread publication scan failed; the durable outbox will be retried")
            null
        }

    private companion object {
        const val FAILURE_WAIT_MILLIS = 250L
        const val SHUTDOWN_WAIT_MILLIS = 3_000L
        val logger = LoggerFactory.getLogger(UnreadPublicationRuntime::class.java)
    }
}
