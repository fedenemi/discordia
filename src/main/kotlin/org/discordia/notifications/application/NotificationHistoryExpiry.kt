package org.discordia.notifications.application

import org.slf4j.LoggerFactory
import org.springframework.context.annotation.Profile
import org.springframework.dao.DataAccessException
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Component

/** A bounded leaf-row purge keeps retention independent of client activity and publisher flags. */
@Component
@Profile("!migration")
class NotificationHistoryExpiry(private val store: NotificationHistoryStore) {
    @Scheduled(fixedDelay = 5000)
    fun expire() {
        try {
            store.purgeExpired()
        } catch (failure: DataAccessException) {
            LoggerFactory.getLogger(javaClass)
                .warn("Notification history expiry unavailable ({})", failure.javaClass.simpleName)
        }
    }
}
