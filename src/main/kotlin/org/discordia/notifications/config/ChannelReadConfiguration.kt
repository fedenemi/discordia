package org.discordia.notifications.config

import java.net.URI
import java.net.http.HttpClient
import javax.sql.DataSource
import org.discordia.notifications.application.ChannelAccessDecisionPort
import org.discordia.notifications.application.ChannelReadStore
import org.discordia.notifications.application.CommittedChannelSequencePort
import org.discordia.notifications.application.MarkChannelReadHandler
import org.discordia.notifications.application.MarkChannelReadService
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.integration.HttpChannelAccessDecisionAdapter
import org.discordia.notifications.integration.HttpCommittedChannelSequenceAdapter
import org.discordia.notifications.integration.InternalRequestAuthenticator
import org.discordia.notifications.persistence.PostgresChannelReadStore
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import tools.jackson.databind.ObjectMapper

/** Runtime wiring for the enabled, request-time channel-read workflow. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@ConditionalOnProperty(prefix = "discordia.channel-read", name = ["enabled"], havingValue = "true")
class ChannelReadConfiguration {

    /** Creates the transactional persistence boundary unless a fixture supplies one. */
    @Bean
    @ConditionalOnMissingBean(ChannelReadStore::class)
    fun postgresChannelReadStore(
        dataSource: DataSource,
        unreadPublicationStore: UnreadPublicationStore,
    ): ChannelReadStore =
        PostgresChannelReadStore(
            jdbc = NamedParameterJdbcTemplate(dataSource),
            unreadPublications = unreadPublicationStore,
        )

    /** Creates the bounded client shared by both internal dependency adapters. */
    @Bean
    @ConditionalOnMissingBean(name = ["channelReadHttpClient"])
    fun channelReadHttpClient(properties: ChannelReadProperties): HttpClient =
        HttpClient.newBuilder().connectTimeout(properties.connectTimeout).build()

    /** Adds the mandatory service credential without putting it in URLs or logs. */
    @Bean
    @ConditionalOnMissingBean(InternalRequestAuthenticator::class)
    fun channelReadRequestAuthenticator(
        properties: ChannelReadProperties
    ): InternalRequestAuthenticator = InternalRequestAuthenticator { request ->
        request.header(properties.serviceAuthHeader, properties.serviceCredential)
    }

    /** Creates the Servers adapter for the provisional fixture contract. */
    @Bean
    @ConditionalOnMissingBean(ChannelAccessDecisionPort::class)
    fun serversChannelAccessDecisionPort(
        properties: ChannelReadProperties,
        channelReadHttpClient: HttpClient,
        channelReadRequestAuthenticator: InternalRequestAuthenticator,
        objectMapper: ObjectMapper,
    ): ChannelAccessDecisionPort =
        HttpChannelAccessDecisionAdapter(
            endpoint = endpoint(properties.serversBaseUrl, properties.serversAccessPath),
            client = channelReadHttpClient,
            responseTimeout = properties.responseTimeout,
            authenticator = channelReadRequestAuthenticator,
            objectMapper = objectMapper,
            maxResponseBytes = properties.maxResponseBytes,
        )

    /** Creates the adapter for Communications' exact committed-sequence endpoint. */
    @Bean
    @ConditionalOnMissingBean(CommittedChannelSequencePort::class)
    fun communicationsCommittedChannelSequencePort(
        properties: ChannelReadProperties,
        channelReadHttpClient: HttpClient,
        channelReadRequestAuthenticator: InternalRequestAuthenticator,
        objectMapper: ObjectMapper,
    ): CommittedChannelSequencePort =
        HttpCommittedChannelSequenceAdapter(
            endpoint =
                endpoint(properties.communicationsBaseUrl, properties.communicationsSequencePath),
            client = channelReadHttpClient,
            responseTimeout = properties.responseTimeout,
            authenticator = channelReadRequestAuthenticator,
            objectMapper = objectMapper,
            maxResponseBytes = properties.maxResponseBytes,
        )

    /** Creates the application coordinator after external calls remain outside the transaction. */
    @Bean
    @ConditionalOnMissingBean(MarkChannelReadHandler::class)
    fun productionMarkChannelReadHandler(
        channelAccessDecisionPort: ChannelAccessDecisionPort,
        committedChannelSequencePort: CommittedChannelSequencePort,
        channelReadStore: ChannelReadStore,
    ): MarkChannelReadHandler =
        MarkChannelReadService(
            channelAccess = channelAccessDecisionPort,
            committedSequence = committedChannelSequencePort,
            store = channelReadStore,
        )

    private fun endpoint(baseUrl: String, path: String): URI =
        URI.create(baseUrl.trimEnd('/') + "/" + path.trimStart('/'))
}
