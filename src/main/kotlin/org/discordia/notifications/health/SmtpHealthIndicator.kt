package org.discordia.notifications.health

import jakarta.annotation.PreDestroy
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.discordia.notifications.config.RecoveryEmailProperties
import org.discordia.notifications.config.SmtpProbeProperties
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.boot.mail.autoconfigure.MailProperties
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

/**
 * Probes SMTP availability with a bounded greeting-and-quit exchange.
 *
 * Each potentially blocking socket operation runs on a virtual thread and forcibly closes the
 * socket on timeout, interruption, or failure.
 *
 * @property mailProperties configured SMTP host and port.
 * @property probeProperties connection, read, and write timeouts.
 */
@Component("mail")
@Profile("!migration")
class SmtpHealthIndicator(
    private val mailProperties: MailProperties,
    private val probeProperties: SmtpProbeProperties,
    private val recoveryEmailProperties: RecoveryEmailProperties,
) : HealthIndicator {

    /** Executor used to impose deadlines on otherwise blocking socket operations. */
    private val probeExecutor: ExecutorService = Executors.newVirtualThreadPerTaskExecutor()

    /** Sockets that must be closed if the application shuts down during a probe. */
    private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()

    /** Closes in-flight probe sockets and stops the probe executor during application shutdown. */
    @PreDestroy
    fun shutdownProbeExecutor() {
        activeSockets.forEach(::closeSocket)
        probeExecutor.shutdownNow()
    }

    /**
     * Returns `UP` when email delivery is disabled, or after a valid SMTP greeting and quit
     * response when delivery is enabled.
     */
    override fun health(): Health =
        if (!recoveryEmailProperties.enabled) {
            Health.up().build()
        } else {
            runCatching { probe() }
                .fold(onSuccess = { Health.up().build() }, onFailure = { Health.down().build() })
        }

    /**
     * Opens the configured SMTP endpoint, verifies its `220` greeting, and completes a `QUIT`
     * exchange with a `221` response.
     */
    private fun probe() {
        val socket = Socket()
        activeSockets += socket
        try {
            socket.use {
                bounded(probeProperties.connectionTimeout, socket) {
                    socket.connect(
                        InetSocketAddress(mailProperties.host, mailProperties.port ?: 25),
                        probeProperties.connectionTimeout.toIntMillis(),
                    )
                }
                socket.soTimeout = probeProperties.readTimeout.toIntMillis()
                val reader =
                    BufferedReader(
                        InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII)
                    )
                val writer = OutputStreamWriter(socket.getOutputStream(), StandardCharsets.US_ASCII)

                check(readBounded(reader, socket).startsWith("220"))
                writeBounded(writer, socket, "QUIT\r\n")
                check(readBounded(reader, socket).startsWith("221"))
            }
        } finally {
            activeSockets -= socket
        }
    }

    /** Reads one SMTP response line within the configured read deadline. */
    private fun readBounded(reader: BufferedReader, socket: Socket): String =
        bounded(probeProperties.readTimeout, socket) {
            reader.readLine() ?: error("SMTP closed connection")
        }

    /** Writes and flushes one SMTP command within the configured write deadline. */
    private fun writeBounded(writer: OutputStreamWriter, socket: Socket, value: String) {
        bounded(probeProperties.writeTimeout, socket) {
            writer.write(value)
            writer.flush()
        }
    }

    /**
     * Runs a blocking socket [operation] with a hard [timeout].
     *
     * @return the operation result.
     * @throws TimeoutException when the deadline elapses.
     * @throws InterruptedException when the waiting thread is interrupted.
     */
    private fun <T> bounded(timeout: Duration, socket: Socket, operation: () -> T): T {
        val future = probeExecutor.submit(Callable(operation))
        return try {
            future.get(timeout.toMillis(), TimeUnit.MILLISECONDS)
        } catch (timeoutException: TimeoutException) {
            cancel(future, socket)
            throw timeoutException
        } catch (interruptedException: InterruptedException) {
            cancel(future, socket)
            Thread.currentThread().interrupt()
            throw interruptedException
        } catch (executionException: ExecutionException) {
            closeSocket(socket)
            throw (executionException.cause ?: executionException)
        } catch (failure: Throwable) {
            closeSocket(socket)
            throw failure
        } finally {
            if (!future.isDone) {
                cancel(future, socket)
            }
        }
    }

    /** Closes [socket] before interrupting its in-flight [future]. */
    private fun cancel(future: Future<*>, socket: Socket) {
        closeSocket(socket)
        future.cancel(true)
    }

    /** Best-effort socket close used from health and shutdown paths. */
    private fun closeSocket(socket: Socket) {
        runCatching { socket.close() }
    }
}

/** Converts a duration to a positive, bounded socket timeout in milliseconds. */
private fun Duration.toIntMillis(): Int = toMillis().coerceIn(1, Int.MAX_VALUE.toLong()).toInt()
