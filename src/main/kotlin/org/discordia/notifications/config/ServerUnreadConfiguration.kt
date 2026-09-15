package org.discordia.notifications.config

import java.net.URI
import java.net.http.HttpClient
import javax.sql.DataSource
import org.discordia.notifications.application.GetServerUnread
import org.discordia.notifications.application.ServerUnreadHandler
import org.discordia.notifications.application.ServerUnreadStore
import org.discordia.notifications.application.ServerUnreadVisibilityPort
import org.discordia.notifications.integration.HttpServerUnreadVisibilityAdapter
import org.discordia.notifications.integration.InternalRequestAuthenticator
import org.discordia.notifications.persistence.PostgresServerUnreadStore
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import tools.jackson.databind.ObjectMapper

/** Runtime wiring for the independently enabled server unread snapshot workflow. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@ConditionalOnProperty(
    prefix = "discordia.channel-read",
    name = ["unread-enabled"],
    havingValue = "true",
)
class ServerUnreadConfiguration {

    /** Reuses the bounded HTTP client name used by the existing channel-read configuration. */
    @Bean("channelReadHttpClient")
    @ConditionalOnMissingBean(name = ["channelReadHttpClient"])
    fun channelReadHttpClient(properties: ChannelReadProperties): HttpClient =
        HttpClient.newBuilder().connectTimeout(properties.connectTimeout).build()

    /** Adds the configured internal credential without putting it in URLs or logs. */
    @Bean("channelReadRequestAuthenticator")
    @ConditionalOnMissingBean(InternalRequestAuthenticator::class)
    fun channelReadRequestAuthenticator(
        properties: ChannelReadProperties
    ): InternalRequestAuthenticator = InternalRequestAuthenticator { request ->
        request.header(properties.serviceAuthHeader, properties.serviceCredential)
    }

    /** Creates the paged Servers adapter unless a fixture supplies the provider boundary. */
    @Bean
    @ConditionalOnMissingBean(ServerUnreadVisibilityPort::class)
    fun serversUnreadVisibilityPort(
        properties: ChannelReadProperties,
        @org.springframework.beans.factory.annotation.Qualifier("channelReadHttpClient")
        channelReadHttpClient: HttpClient,
        channelReadRequestAuthenticator: InternalRequestAuthenticator,
        objectMapper: ObjectMapper,
    ): ServerUnreadVisibilityPort =
        HttpServerUnreadVisibilityAdapter(
            endpoint = endpoint(properties.serversBaseUrl, properties.serversAccessPath),
            client = channelReadHttpClient,
            responseTimeout = properties.responseTimeout,
            unreadDeadline = properties.unreadDeadline,
            authenticator = channelReadRequestAuthenticator,
            objectMapper = objectMapper,
            maxResponseBytes = properties.maxResponseBytes,
        )

    /** Creates the local unread query unless a database fixture supplies one. */
    @Bean
    @ConditionalOnMissingBean(ServerUnreadStore::class)
    fun postgresServerUnreadStore(dataSource: DataSource): ServerUnreadStore =
        PostgresServerUnreadStore(NamedParameterJdbcTemplate(dataSource))

    /** Creates the application coordinator after all Servers pages are complete. */
    @Bean
    @ConditionalOnMissingBean(ServerUnreadHandler::class)
    fun getServerUnread(
        serverUnreadVisibilityPort: ServerUnreadVisibilityPort,
        serverUnreadStore: ServerUnreadStore,
    ): GetServerUnread = GetServerUnread(serverUnreadVisibilityPort, serverUnreadStore)

    private fun endpoint(baseUrl: String, path: String): URI =
        URI.create(baseUrl.trimEnd('/') + "/" + path.trimStart('/'))
}
