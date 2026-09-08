package org.discordia.notifications.config

import jakarta.validation.constraints.NotBlank
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.validation.annotation.Validated

@ConfigurationProperties("discordia.migration")
@Validated
data class MigrationProperties(@field:NotBlank val runtimeRole: String = "")
