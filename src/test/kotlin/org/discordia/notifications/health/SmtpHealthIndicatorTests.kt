package org.discordia.notifications.health

import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.ServerSocket
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.discordia.notifications.config.RecoveryEmailProperties
import org.discordia.notifications.config.SmtpProbeProperties
import org.junit.jupiter.api.Test
import org.springframework.boot.health.contributor.Status
import org.springframework.boot.mail.autoconfigure.MailProperties

class SmtpHealthIndicatorTests {

    @Test
    fun reportsUpWithoutConnectingWhenRecoveryEmailIsDisabled() {
        val unavailablePort = ServerSocket(0).use { it.localPort }
        val indicator = indicator(unavailablePort, recoveryEmailEnabled = false)

        try {
            assertEquals(Status.UP, indicator.health().status)
        } finally {
            indicator.shutdownProbeExecutor()
        }
    }

    @Test
    fun reportsUpForACompleteSmtpProbe() {
        val server = SmtpServer { socket, _ ->
            val writer = socket.asciiWriter()
            writer.write("220 ready\r\n")
            writer.flush()
            socket.asciiReader().readLine()
            writer.write("221 bye\r\n")
            writer.flush()
        }
        val indicator = indicator(server.port)

        try {
            assertEquals(Status.UP, indicator.health().status)
            server.completed.get(1, TimeUnit.SECONDS)
        } finally {
            indicator.shutdownProbeExecutor()
            server.close()
        }
    }

    @Test
    fun reportsDownForAnOrdinarySmtpFailure() {
        val server = SmtpServer { socket, _ ->
            val writer = socket.asciiWriter()
            writer.write("550 unavailable\r\n")
            writer.flush()
        }
        val indicator = indicator(server.port)

        try {
            assertEquals(Status.DOWN, indicator.health().status)
            server.completed.get(1, TimeUnit.SECONDS)
        } finally {
            indicator.shutdownProbeExecutor()
            server.close()
        }
    }

    @Test
    fun recoversAfterAnOrdinarySmtpFailure() {
        val server =
            SmtpServer(sessionCount = 2) { socket, session ->
                val writer = socket.asciiWriter()
                if (session == 0) {
                    writer.write("550 temporary failure\r\n")
                    writer.flush()
                } else {
                    writer.write("220 ready\r\n")
                    writer.flush()
                    socket.asciiReader().readLine()
                    writer.write("221 bye\r\n")
                    writer.flush()
                }
            }
        val indicator = indicator(server.port)

        try {
            assertEquals(Status.DOWN, indicator.health().status)
            assertEquals(Status.UP, indicator.health().status)
            server.completed.get(1, TimeUnit.SECONDS)
        } finally {
            indicator.shutdownProbeExecutor()
            server.close()
        }
    }

    @Test
    fun closesTheSocketWhenTheGreetingDeadlineExpires() {
        val server = SmtpServer { socket, _ ->
            while (socket.getInputStream().read() != -1) {
                // Wait for the probe to close the stalled session.
            }
        }
        val indicator =
            indicator(
                server.port,
                SmtpProbeProperties(
                    connectionTimeout = Duration.ofSeconds(1),
                    readTimeout = Duration.ofMillis(50),
                    writeTimeout = Duration.ofMillis(50),
                ),
            )

        try {
            assertEquals(Status.DOWN, indicator.health().status)
            server.completed.get(1, TimeUnit.SECONDS)
        } finally {
            indicator.shutdownProbeExecutor()
            server.close()
        }
    }

    @Test
    fun closesAnActiveProbeWhenTheIndicatorShutsDown() {
        val server = SmtpServer { socket, _ ->
            while (socket.getInputStream().read() != -1) {
                // Wait for shutdown to close the stalled session.
            }
        }
        val indicator = indicator(server.port)
        val probeExecutor = Executors.newVirtualThreadPerTaskExecutor()

        try {
            val probe =
                probeExecutor.submit<org.springframework.boot.health.contributor.Health> {
                    indicator.health()
                }
            server.accepted.get(1, TimeUnit.SECONDS)
            indicator.shutdownProbeExecutor()
            assertEquals(Status.DOWN, probe.get(1, TimeUnit.SECONDS).status)
            server.completed.get(1, TimeUnit.SECONDS)
        } finally {
            indicator.shutdownProbeExecutor()
            probeExecutor.shutdownNow()
            assertTrue(probeExecutor.awaitTermination(1, TimeUnit.SECONDS))
            server.close()
        }
    }

    private fun indicator(
        port: Int,
        properties: SmtpProbeProperties =
            SmtpProbeProperties(
                connectionTimeout = Duration.ofMillis(500),
                readTimeout = Duration.ofMillis(500),
                writeTimeout = Duration.ofMillis(500),
            ),
        recoveryEmailEnabled: Boolean = true,
    ): SmtpHealthIndicator {
        val mailProperties =
            MailProperties().also {
                it.host = "127.0.0.1"
                it.port = port
            }
        return SmtpHealthIndicator(
            mailProperties,
            properties,
            RecoveryEmailProperties(enabled = recoveryEmailEnabled),
        )
    }

    private class SmtpServer(
        private val sessionCount: Int = 1,
        private val handler: (Socket, Int) -> Unit,
    ) : AutoCloseable {

        private val server = ServerSocket(0)
        private val executor = Executors.newVirtualThreadPerTaskExecutor()
        private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()
        val port: Int
            get() = server.localPort

        val accepted = CompletableFuture<Socket>()
        val completed = CompletableFuture<Unit>()

        init {
            executor.submit {
                try {
                    repeat(sessionCount) { session ->
                        val socket = server.accept()
                        activeSockets += socket
                        if (!accepted.isDone) {
                            accepted.complete(socket)
                        }
                        try {
                            handler(socket, session)
                        } finally {
                            activeSockets -= socket
                            socket.close()
                        }
                    }
                    completed.complete(Unit)
                } catch (failure: Throwable) {
                    if (!completed.isDone) {
                        completed.completeExceptionally(failure)
                    }
                    if (!accepted.isDone) {
                        accepted.completeExceptionally(failure)
                    }
                }
            }
        }

        override fun close() {
            activeSockets.forEach { runCatching { it.close() } }
            server.close()
            executor.shutdownNow()
            assertTrue(executor.awaitTermination(1, TimeUnit.SECONDS))
        }
    }
}

private fun Socket.asciiReader(): BufferedReader =
    BufferedReader(InputStreamReader(getInputStream(), StandardCharsets.US_ASCII))

private fun Socket.asciiWriter(): OutputStreamWriter =
    OutputStreamWriter(getOutputStream(), StandardCharsets.US_ASCII)
