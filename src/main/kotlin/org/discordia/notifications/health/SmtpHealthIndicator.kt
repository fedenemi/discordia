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
import org.discordia.notifications.config.SmtpProbeProperties
import org.springframework.boot.health.contributor.Health
import org.springframework.boot.health.contributor.HealthIndicator
import org.springframework.boot.mail.autoconfigure.MailProperties
import org.springframework.context.annotation.Profile
import org.springframework.stereotype.Component

@Component("mail")
@Profile("!migration")
class SmtpHealthIndicator(
    private val mailProperties: MailProperties,
    private val probeProperties: SmtpProbeProperties,
) : HealthIndicator {

    private val probeExecutor: ExecutorService = Executors.newVirtualThreadPerTaskExecutor()
    private val activeSockets = ConcurrentHashMap.newKeySet<Socket>()

    @PreDestroy
    fun shutdownProbeExecutor() {
        activeSockets.forEach(::closeSocket)
        probeExecutor.shutdownNow()
    }

    override fun health(): Health =
        runCatching { probe() }
            .fold(onSuccess = { Health.up().build() }, onFailure = { Health.down().build() })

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

    private fun readBounded(reader: BufferedReader, socket: Socket): String =
        bounded(probeProperties.readTimeout, socket) {
            reader.readLine() ?: error("SMTP closed connection")
        }

    private fun writeBounded(writer: OutputStreamWriter, socket: Socket, value: String) {
        bounded(probeProperties.writeTimeout, socket) {
            writer.write(value)
            writer.flush()
        }
    }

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

    private fun cancel(future: Future<*>, socket: Socket) {
        closeSocket(socket)
        future.cancel(true)
    }

    private fun closeSocket(socket: Socket) {
        runCatching { socket.close() }
    }
}

private fun Duration.toIntMillis(): Int = toMillis().coerceIn(1, Int.MAX_VALUE.toLong()).toInt()
