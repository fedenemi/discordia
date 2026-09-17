package org.discordia.notifications.config

import java.net.URI
import org.discordia.notifications.application.RecoveryEmailHandler
import org.discordia.notifications.application.RecoveryEmailSender
import org.discordia.notifications.application.RecoveryEmailService
import org.discordia.notifications.application.RecoveryEmailStore
import org.discordia.notifications.application.RecoveryEnvelopeOpener
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.integration.AesGcmRecoveryEnvelopeOpener
import org.discordia.notifications.integration.SmtpRecoveryEmailSender
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import org.springframework.mail.javamail.JavaMailSender
import org.springframework.scheduling.annotation.EnableScheduling
import tools.jackson.databind.ObjectMapper

/** Wires the enabled recovery-email application flow to its cryptographic and SMTP adapters. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@ConditionalOnProperty(
    prefix = "discordia.recovery-email",
    name = ["enabled"],
    havingValue = "true",
)
@EnableScheduling
class RecoveryEmailConfiguration {

    /** Creates the single-key version-one AES-GCM envelope opener. */
    @Bean
    @ConditionalOnMissingBean(RecoveryEnvelopeOpener::class)
    fun recoveryEnvelopeOpener(
        properties: RecoveryEmailProperties,
        objectMapper: ObjectMapper,
    ): RecoveryEnvelopeOpener =
        AesGcmRecoveryEnvelopeOpener(
            expectedKeyId = properties.envelopeKeyId,
            keyBytes = Base64Url.decode(properties.envelopeKey, 32),
            objectMapper = objectMapper,
        )

    /** Creates the adapter that owns SMTP message construction and acceptance. */
    @Bean
    @ConditionalOnMissingBean(RecoveryEmailSender::class)
    fun recoveryEmailSender(
        mailSender: JavaMailSender,
        properties: RecoveryEmailProperties,
    ): RecoveryEmailSender = SmtpRecoveryEmailSender(mailSender, properties.fromAddress)

    /** Creates the application coordinator while keeping SMTP outside store transactions. */
    @Bean
    @ConditionalOnMissingBean(RecoveryEmailHandler::class)
    fun recoveryEmailHandler(
        store: RecoveryEmailStore,
        envelopeOpener: RecoveryEnvelopeOpener,
        sender: RecoveryEmailSender,
        properties: RecoveryEmailProperties,
    ): RecoveryEmailService =
        RecoveryEmailService(
            store = store,
            envelopeOpener = envelopeOpener,
            sender = sender,
            recoveryLinkBase = URI.create(properties.recoveryLinkBaseUrl),
            leaseDuration = properties.leaseDuration,
        )
}
