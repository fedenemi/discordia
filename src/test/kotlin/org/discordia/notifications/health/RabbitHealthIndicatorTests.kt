package org.discordia.notifications.health

import com.rabbitmq.client.Connection
import com.rabbitmq.client.ConnectionFactory
import java.io.IOException
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.time.Duration
import java.util.ArrayDeque
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.discordia.notifications.config.RabbitProbeProperties
import org.junit.jupiter.api.Test
import org.mockito.BDDMockito.given
import org.mockito.ArgumentMatchers.any
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.springframework.boot.amqp.autoconfigure.RabbitProperties
import org.springframework.boot.health.contributor.Status

class RabbitHealthIndicatorTests {

    @Test
    fun reportsDownWhenRabbitMqIsUnavailable() {
        val unavailablePort = ServerSocket(0).use { it.localPort }
        val rabbitProperties =
            RabbitProperties().also {
                it.host = "127.0.0.1"
                it.port = unavailablePort
                it.username = "guest"
                it.password = "guest"
                it.virtualHost = "/"
            }

        val indicator = RabbitHealthIndicator(rabbitProperties, probeProperties())

        assertEquals(Status.DOWN, indicator.health().status)
    }

    @Test
    fun reportsDownAndClosesTheSocketWhenRabbitHandshakeStalls() {
        val server = ServerSocket(0)
        val accepted = CompletableFuture<Socket>()
        val acceptor = Executors.newVirtualThreadPerTaskExecutor()
        acceptor.submit {
            try {
                accepted.complete(server.accept())
            } catch (failure: Throwable) {
                accepted.completeExceptionally(failure)
            }
        }
        val rabbitProperties =
            RabbitProperties().also {
                it.host = "127.0.0.1"
                it.port = server.localPort
                it.username = "guest"
                it.password = "guest"
                it.virtualHost = "/"
            }
        val indicator = RabbitHealthIndicator(rabbitProperties, probeProperties())

        try {
            assertEquals(Status.DOWN, indicator.health().status)
            accepted.get(1, TimeUnit.SECONDS).use { peer ->
                peer.soTimeout = 1_000
                var reachedEof = false
                val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(1)
                while (System.nanoTime() < deadline) {
                    try {
                        if (peer.getInputStream().read() == -1) {
                            reachedEof = true
                            break
                        }
                    } catch (_: SocketTimeoutException) {
                        break
                    }
                }
                assertTrue(reachedEof)
            }
        } finally {
            server.close()
            acceptor.shutdownNow()
            assertTrue(acceptor.awaitTermination(1, TimeUnit.SECONDS))
        }
    }

    @Test
    fun recoversAfterAConnectionFailure() {
        val failingFactory = mock(ConnectionFactory::class.java)
        given(failingFactory.newConnection()).willThrow(IOException("temporary failure"))
        val healthyFactory = mock(ConnectionFactory::class.java)
        val connection = mock(Connection::class.java)
        given(healthyFactory.newConnection()).willReturn(connection)
        given(connection.isOpen).willReturn(true)
        val factories =
            ArrayDeque<ConnectionFactory>().apply {
                add(failingFactory)
                add(healthyFactory)
            }
        val rabbitProperties = RabbitProperties()
        val indicator =
            RabbitHealthIndicator(rabbitProperties, probeProperties()) { factories.removeFirst() }

        assertEquals(Status.DOWN, indicator.health().status)
        assertEquals(Status.UP, indicator.health().status)
        verify(connection).close()
    }

    @Test
    fun appliesRuntimeTlsAndHostnameVerificationToTheProbe() {
        val factory = mock(ConnectionFactory::class.java)
        val connection = mock(Connection::class.java)
        given(factory.newConnection()).willReturn(connection)
        given(connection.isOpen).willReturn(true)
        val rabbitProperties =
            RabbitProperties().also { properties -> properties.ssl.enabled = true }
        val indicator = RabbitHealthIndicator(rabbitProperties, probeProperties()) { factory }

        assertEquals(Status.UP, indicator.health().status)

        verify(factory).useSslProtocol(any(SSLContext::class.java))
        verify(factory).enableHostnameVerification()
        verify(connection).close()
    }

    private fun probeProperties() =
        RabbitProbeProperties(
            connectionTimeout = Duration.ofMillis(100),
            handshakeTimeout = Duration.ofMillis(100),
        )
}
