package org.discordia.notifications.controller

import com.fasterxml.jackson.annotation.JsonProperty
import jakarta.servlet.http.HttpServletResponse
import java.util.UUID
import org.discordia.notifications.application.PushPlatform
import org.discordia.notifications.application.PushPreferences
import org.discordia.notifications.application.PushRegistration
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Profile
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.web.bind.annotation.*

/** Strict boolean body; the shared JSON configuration disables scalar coercion. */
data class PushSettingsRequest(@param:JsonProperty(required = true) val pushEnabled: Boolean)

/** Account-wide push switch as returned to every client. */
data class PushSettingsResponse(val pushEnabled: Boolean)

/** Raw device body; values are validated below so errors stay a uniform 400. */
data class PushDeviceRequest(
    @param:JsonProperty(required = true) val platform: String,
    @param:JsonProperty(required = true) val token: String,
)

/**
 * Account push switch and device registration routes.
 *
 * Identity comes only from Gateway headers; the path's installation ID never selects another
 * account, because every store operation is additionally scoped to the caller. Registration also
 * requires the Gateway session ID so a later `users.session_revoked.v1` can withdraw the binding.
 * The routes exist only while push is enabled, which lets clients treat 404 as "unavailable".
 */
@RestController
@Profile("!migration")
@ConditionalOnProperty(prefix = "discordia.push", name = ["enabled"], havingValue = "true")
@RequestMapping("/api/v1/notifications/push")
class PushController(private val push: PushPreferences) {
    @GetMapping("/settings", produces = [MediaType.APPLICATION_JSON_VALUE])
    fun settings(
        @RequestHeader(name = USER_HEADER, required = false) user: String?,
        response: HttpServletResponse,
    ): PushSettingsResponse {
        response.setHeader("Cache-Control", "no-store")
        return PushSettingsResponse(push.isEnabled(identity(user)))
    }

    @PutMapping(
        "/settings",
        consumes = [MediaType.APPLICATION_JSON_VALUE],
        produces = [MediaType.APPLICATION_JSON_VALUE],
    )
    fun setSettings(
        @RequestHeader(name = USER_HEADER, required = false) user: String?,
        @RequestBody request: PushSettingsRequest,
        response: HttpServletResponse,
    ): PushSettingsResponse {
        response.setHeader("Cache-Control", "no-store")
        return PushSettingsResponse(push.setEnabled(identity(user), request.pushEnabled))
    }

    @PutMapping("/devices/{installation_id}", consumes = [MediaType.APPLICATION_JSON_VALUE])
    @ResponseStatus(HttpStatus.NO_CONTENT)
    fun register(
        @PathVariable("installation_id") installationId: String,
        @RequestHeader(name = USER_HEADER, required = false) user: String?,
        @RequestHeader(name = SESSION_HEADER, required = false) session: String?,
        @RequestBody request: PushDeviceRequest,
        response: HttpServletResponse,
    ) {
        response.setHeader("Cache-Control", "no-store")
        val userId = identity(user)
        val sessionId = identity(session)
        val platform = PushPlatform.fromWire(request.platform) ?: throw malformed()
        if (
            request.token.length !in 1..MAX_TOKEN_LENGTH ||
                request.token.any { it.code !in 0x21..0x7e }
        )
            throw malformed()
        push.register(
            PushRegistration(userId, sessionId, canonical(installationId), platform, request.token)
        )
    }

    @DeleteMapping("/devices/{installation_id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    fun unregister(
        @PathVariable("installation_id") installationId: String,
        @RequestHeader(name = USER_HEADER, required = false) user: String?,
        response: HttpServletResponse,
    ) {
        response.setHeader("Cache-Control", "no-store")
        push.unregister(identity(user), canonical(installationId))
    }

    private fun canonical(raw: String): UUID {
        val id = runCatching { UUID.fromString(raw) }.getOrNull()
        if (id == null || id.toString() != raw) throw malformed()
        return id
    }

    private fun identity(raw: String?): UUID =
        try {
            canonical(raw ?: throw AuthenticationContextException())
        } catch (_: MalformedServerUnreadRequestException) {
            throw AuthenticationContextException()
        }

    private fun malformed() = MalformedServerUnreadRequestException()

    private companion object {
        const val USER_HEADER = "X-Discordia-User-Id"
        const val SESSION_HEADER = "X-Discordia-Session-Id"
        const val MAX_TOKEN_LENGTH = 4096
    }
}
