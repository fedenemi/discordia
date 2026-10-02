package org.discordia.notifications.config

import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

/**
 * Validated runtime gate for unread broker publication; database outbox writes are always active.
 */
@Validated
@ConfigurationProperties("discordia.unread-live")
data class UnreadLiveProperties(val enabled: Boolean = false)
