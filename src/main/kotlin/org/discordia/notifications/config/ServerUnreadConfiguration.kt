package org.discordia.notifications.config

import java.net.URI
import java.net.http.HttpClient
import javax.sql.DataSource
import org.discordia.notifications.application.GetServerUnread
import org.discordia.notifications.application.MarkAllRead
import org.discordia.notifications.application.MarkAllReadHandler
import org.discordia.notifications.application.MarkAllReadStore
import org.discordia.notifications.application.ServerUnreadHandler
import org.discordia.notifications.application.ServerUnreadStore
import org.discordia.notifications.application.ServerUnreadVisibilityPort
import org.discordia.notifications.application.UnreadPublicationStore
import org.discordia.notifications.integration.HttpServerUnreadVisibilityAdapter
import org.discordia.notifications.integration.InternalRequestAuthenticator
import org.discordia.notifications.integration.ProviderCallGuard
import org.discordia.notifications.observability.OutboundHttpTracing
import org.discordia.notifications.persistence.PostgresMarkAllReadStore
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

    /** History shares current visibility without keeping a database transaction during HTTP. */
    @Bean
    fun getNotificationHistory(
        visibility: ServerUnreadVisibilityPort,
        store: org.discordia.notifications.application.NotificationHistoryStore,
    ) = org.discordia.notifications.application.GetNotificationHistory(visibility, store)

    /** Reuses the bounded HTTP client name used by the existing channel-read configuration. */
    @Bean("channelReadHttpClient")
    @ConditionalOnMissingBean(name = ["channelReadHttpClient"])
    fun channelReadHttpClient(
        properties: ChannelReadProperties,
        outboundHttpTracing: OutboundHttpTracing,
    ): HttpClient =
        outboundHttpTracing.instrument(
            HttpClient.newBuilder().connectTimeout(properties.connectTimeout).build()
        )

    /** Adds the configured internal credential without putting it in URLs or logs. */
    @Bean("channelReadRequestAuthenticator")
    @ConditionalOnMissingBean(InternalRequestAuthenticator::class)
    fun channelReadRequestAuthenticator(
        properties: ChannelReadProperties
    ): InternalRequestAuthenticator = InternalRequestAuthenticator { request ->
        request.header(properties.serviceAuthHeader, properties.serviceCredential)
    }

    /** Shares one Servers circuit breaker with the channel-read configuration when both exist. */
    @Bean(SERVERS_PROVIDER_GUARD)
    @ConditionalOnMissingBean(name = [SERVERS_PROVIDER_GUARD])
    fun serversProviderGuard(properties: ChannelReadProperties): ProviderCallGuard =
        providerCallGuard("Servers", properties)

    /** Creates the paged Servers adapter unless a fixture supplies the provider boundary. */
    @Bean
    @ConditionalOnMissingBean(ServerUnreadVisibilityPort::class)
    fun serversUnreadVisibilityPort(
        properties: ChannelReadProperties,
        @org.springframework.beans.factory.annotation.Qualifier("channelReadHttpClient")
        channelReadHttpClient: HttpClient,
        channelReadRequestAuthenticator: InternalRequestAuthenticator,
        objectMapper: ObjectMapper,
        @org.springframework.beans.factory.annotation.Qualifier(SERVERS_PROVIDER_GUARD)
        serversProviderGuard: ProviderCallGuard,
    ): ServerUnreadVisibilityPort =
        HttpServerUnreadVisibilityAdapter(
            endpoint = endpoint(properties.serversBaseUrl, properties.serversAccessPath),
            client = channelReadHttpClient,
            responseTimeout = properties.responseTimeout,
            unreadDeadline = properties.unreadDeadline,
            authenticator = channelReadRequestAuthenticator,
            objectMapper = objectMapper,
            guard = serversProviderGuard,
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
        notificationMuteStore: org.discordia.notifications.application.NotificationMuteStore,
    ): GetServerUnread =
        GetServerUnread(serverUnreadVisibilityPort, serverUnreadStore, notificationMuteStore)

    /** Creates mark-all persistence only when the channel-read write gate is also enabled. */
    @Bean
    @ConditionalOnProperty(
        prefix = "discordia.channel-read",
        name = ["enabled"],
        havingValue = "true",
    )
    @ConditionalOnMissingBean(MarkAllReadStore::class)
    fun postgresMarkAllReadStore(
        dataSource: DataSource,
        unreadPublicationStore: UnreadPublicationStore,
    ): MarkAllReadStore =
        PostgresMarkAllReadStore(
            jdbc = NamedParameterJdbcTemplate(dataSource),
            unreadPublications = unreadPublicationStore,
        )

    /** Creates the global mark-all coordinator only when both existing gates are enabled. */
    @Bean
    @ConditionalOnProperty(
        prefix = "discordia.channel-read",
        name = ["enabled"],
        havingValue = "true",
    )
    @ConditionalOnMissingBean(MarkAllReadHandler::class)
    fun markAllRead(
        serverUnreadVisibilityPort: ServerUnreadVisibilityPort,
        markAllReadStore: MarkAllReadStore,
    ): MarkAllReadHandler = MarkAllRead(serverUnreadVisibilityPort, markAllReadStore)

    private fun endpoint(baseUrl: String, path: String): URI =
        URI.create(baseUrl.trimEnd('/') + "/" + path.trimStart('/'))
}
