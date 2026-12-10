package org.discordia.notifications.config

import jakarta.validation.constraints.AssertTrue
import jakarta.validation.constraints.Positive
import java.time.Duration
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

/**
 * Database and connection-pool limits used by runtime persistence and readiness probes.
 *
 * @property connectTimeout maximum time allowed to establish a database connection.
 * @property socketTimeout maximum database socket wait time.
 * @property poolConnectionTimeout maximum time to borrow a connection from the pool.
 * @property poolValidationTimeout maximum time to validate a pooled connection.
 * @property poolMaxSize maximum number of connections retained by the pool.
 */
@ConfigurationProperties("discordia.database")
@Validated
data class DatabaseProperties(
    val connectTimeout: Duration = Duration.ofSeconds(2),
    val socketTimeout: Duration = Duration.ofSeconds(2),
    val poolConnectionTimeout: Duration = Duration.ofSeconds(2),
    val poolValidationTimeout: Duration = Duration.ofSeconds(1),
    @field:Positive val poolMaxSize: Int = 10,
) {
    /** Returns whether [connectTimeout] is strictly positive. */
    @AssertTrue(message = "Database connect timeout must be positive")
    fun hasPositiveConnectTimeout(): Boolean = isPositive(connectTimeout)

    /** Returns whether [socketTimeout] is strictly positive. */
    @AssertTrue(message = "Database socket timeout must be positive")
    fun hasPositiveSocketTimeout(): Boolean = isPositive(socketTimeout)

    /** Returns whether [poolConnectionTimeout] is strictly positive. */
    @AssertTrue(message = "Database pool connection timeout must be positive")
    fun hasPositivePoolConnectionTimeout(): Boolean = isPositive(poolConnectionTimeout)

    /** Returns whether [poolValidationTimeout] is strictly positive. */
    @AssertTrue(message = "Database pool validation timeout must be positive")
    fun hasPositivePoolValidationTimeout(): Boolean = isPositive(poolValidationTimeout)

    /** Returns whether validation can complete within the pool connection timeout. */
    @AssertTrue(message = "Database pool validation timeout must not exceed connection timeout")
    fun hasValidPoolTimeouts(): Boolean = poolValidationTimeout <= poolConnectionTimeout

    /** Returns whether [duration] is greater than zero. */
    private fun isPositive(duration: Duration): Boolean = !duration.isZero && !duration.isNegative
}

/**
 * Network timeouts used by RabbitMQ connection probes and runtime connections.
 *
 * @property connectionTimeout maximum time allowed to establish a TCP connection.
 * @property handshakeTimeout maximum time allowed to complete the AMQP handshake.
 */
@ConfigurationProperties("discordia.probes.rabbitmq")
@Validated
data class RabbitProbeProperties(
    val connectionTimeout: Duration = Duration.ofSeconds(2),
    val handshakeTimeout: Duration = Duration.ofSeconds(2),
) {
    /** Returns whether [connectionTimeout] is strictly positive. */
    @AssertTrue(message = "RabbitMQ connection timeout must be positive")
    fun hasPositiveConnectionTimeout(): Boolean = isPositive(connectionTimeout)

    /** Returns whether [handshakeTimeout] is strictly positive. */
    @AssertTrue(message = "RabbitMQ handshake timeout must be positive")
    fun hasPositiveHandshakeTimeout(): Boolean = isPositive(handshakeTimeout)

    /** Returns whether [duration] is greater than zero. */
    private fun isPositive(duration: Duration): Boolean = !duration.isZero && !duration.isNegative
}

/**
 * Network timeouts used by the SMTP readiness probe.
 *
 * @property connectionTimeout maximum time allowed to establish an SMTP connection.
 * @property readTimeout maximum time allowed for each SMTP response read.
 * @property writeTimeout maximum time allowed to send an SMTP command.
 */
@ConfigurationProperties("discordia.probes.smtp")
@Validated
data class SmtpProbeProperties(
    val connectionTimeout: Duration = Duration.ofSeconds(2),
    val readTimeout: Duration = Duration.ofSeconds(2),
    val writeTimeout: Duration = Duration.ofSeconds(2),
) {
    /** Returns whether [connectionTimeout] is strictly positive. */
    @AssertTrue(message = "SMTP connection timeout must be positive")
    fun hasPositiveConnectionTimeout(): Boolean = isPositive(connectionTimeout)

    /** Returns whether [readTimeout] is strictly positive. */
    @AssertTrue(message = "SMTP read timeout must be positive")
    fun hasPositiveReadTimeout(): Boolean = isPositive(readTimeout)

    /** Returns whether [writeTimeout] is strictly positive. */
    @AssertTrue(message = "SMTP write timeout must be positive")
    fun hasPositiveWriteTimeout(): Boolean = isPositive(writeTimeout)

    /** Returns whether [duration] is greater than zero. */
    private fun isPositive(duration: Duration): Boolean = !duration.isZero && !duration.isNegative
}
