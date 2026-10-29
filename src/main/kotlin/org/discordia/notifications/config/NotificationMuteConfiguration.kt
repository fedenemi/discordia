package org.discordia.notifications.config

import javax.sql.DataSource
import org.discordia.notifications.application.NotificationMuteStore
import org.discordia.notifications.application.NotificationMutes
import org.discordia.notifications.application.ServerUnreadVisibilityPort
import org.discordia.notifications.persistence.PostgresNotificationMuteStore
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate

/** Reuses the existing unread authorization provider and its feature gate, without new settings. */
@Configuration(proxyBeanMethods = false)
@Profile("!migration")
@ConditionalOnProperty(
    prefix = "discordia.channel-read",
    name = ["unread-enabled"],
    havingValue = "true",
)
class NotificationMuteConfiguration {
    @Bean
    fun notificationMuteStore(
        dataSource: DataSource,
        publications: org.discordia.notifications.application.UnreadPublicationStore,
    ): NotificationMuteStore =
        PostgresNotificationMuteStore(NamedParameterJdbcTemplate(dataSource), publications)

    @Bean
    fun notificationMutes(visibility: ServerUnreadVisibilityPort, store: NotificationMuteStore) =
        NotificationMutes(visibility, store)
}
