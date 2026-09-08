package org.discordia.notifications.config

import jakarta.validation.constraints.AssertTrue
import jakarta.validation.constraints.Positive
import java.time.Duration
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

@ConfigurationProperties("discordia.database")
@Validated
data class DatabaseProperties(
    val connectTimeout: Duration = Duration.ofSeconds(2),
    val socketTimeout: Duration = Duration.ofSeconds(2),
    val poolConnectionTimeout: Duration = Duration.ofSeconds(2),
    val poolValidationTimeout: Duration = Duration.ofSeconds(1),
    @field:Positive val poolMaxSize: Int = 10,
) {
    @AssertTrue(message = "Database connect timeout must be positive")
    fun hasPositiveConnectTimeout(): Boolean = isPositive(connectTimeout)

    @AssertTrue(message = "Database socket timeout must be positive")
    fun hasPositiveSocketTimeout(): Boolean = isPositive(socketTimeout)

    @AssertTrue(message = "Database pool connection timeout must be positive")
    fun hasPositivePoolConnectionTimeout(): Boolean = isPositive(poolConnectionTimeout)

    @AssertTrue(message = "Database pool validation timeout must be positive")
    fun hasPositivePoolValidationTimeout(): Boolean = isPositive(poolValidationTimeout)

    @AssertTrue(message = "Database pool validation timeout must not exceed connection timeout")
    fun hasValidPoolTimeouts(): Boolean = poolValidationTimeout <= poolConnectionTimeout

    private fun isPositive(duration: Duration): Boolean = !duration.isZero && !duration.isNegative
}

@ConfigurationProperties("discordia.probes.rabbitmq")
@Validated
data class RabbitProbeProperties(
    val connectionTimeout: Duration = Duration.ofSeconds(2),
    val handshakeTimeout: Duration = Duration.ofSeconds(2),
) {
    @AssertTrue(message = "RabbitMQ connection timeout must be positive")
    fun hasPositiveConnectionTimeout(): Boolean = isPositive(connectionTimeout)

    @AssertTrue(message = "RabbitMQ handshake timeout must be positive")
    fun hasPositiveHandshakeTimeout(): Boolean = isPositive(handshakeTimeout)

    private fun isPositive(duration: Duration): Boolean = !duration.isZero && !duration.isNegative
}

@ConfigurationProperties("discordia.probes.smtp")
@Validated
data class SmtpProbeProperties(
    val connectionTimeout: Duration = Duration.ofSeconds(2),
    val readTimeout: Duration = Duration.ofSeconds(2),
    val writeTimeout: Duration = Duration.ofSeconds(2),
) {
    @AssertTrue(message = "SMTP connection timeout must be positive")
    fun hasPositiveConnectionTimeout(): Boolean = isPositive(connectionTimeout)

    @AssertTrue(message = "SMTP read timeout must be positive")
    fun hasPositiveReadTimeout(): Boolean = isPositive(readTimeout)

    @AssertTrue(message = "SMTP write timeout must be positive")
    fun hasPositiveWriteTimeout(): Boolean = isPositive(writeTimeout)

    private fun isPositive(duration: Duration): Boolean = !duration.isZero && !duration.isNegative
}
