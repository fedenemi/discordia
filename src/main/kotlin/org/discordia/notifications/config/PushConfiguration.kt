package org.discordia.notifications.config

import java.net.http.HttpClient
import org.discordia.notifications.application.PushDelivery
import org.discordia.notifications.application.PushDeliveryStore
import org.discordia.notifications.application.PushPreferences
import org.discordia.notifications.application.PushRegistrationStore
import org.discordia.notifications.application.PushSender
import org.discordia.notifications.integration.FcmAccessTokens
import org.discordia.notifications.integration.FcmPushSender
import org.discordia.notifications.integration.FcmServiceAccount
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import org.springframework.scheduling.annotation.EnableScheduling
import tools.jackson.databind.ObjectMapper

/**
 * Wires the enabled push flow: HTTP preferences, the FCM adapter and the delivery coordinator.
 *
 * Registration storage, the intake recorder and both event listeners exist regardless of this flag
 * (see [PushMessagingConfiguration]); this configuration only adds what talks to clients and FCM.
 * The HTTP client never follows redirects, so the bearer token is sent only to the configured host.
 */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@ConditionalOnProperty(prefix = "discordia.push", name = ["enabled"], havingValue = "true")
@EnableScheduling
class PushConfiguration {
    @Bean fun pushPreferences(store: PushRegistrationStore) = PushPreferences(store)

    @Bean
    @ConditionalOnMissingBean(PushSender::class)
    fun pushSender(properties: PushProperties, mapper: ObjectMapper): PushSender {
        val account = FcmServiceAccount.parse(properties.serviceAccountBase64)
        val client =
            HttpClient.newBuilder()
                .connectTimeout(properties.connectTimeout)
                .followRedirects(HttpClient.Redirect.NEVER)
                .build()
        return FcmPushSender(
            account,
            FcmAccessTokens(account, client, mapper, properties.requestTimeout),
            client,
            mapper,
            properties.fcmBaseUri(),
            properties.requestTimeout,
        )
    }

    @Bean
    fun pushDelivery(store: PushDeliveryStore, sender: PushSender) = PushDelivery(store, sender)
}
