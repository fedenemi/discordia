package org.discordia.notifications.observability

import java.util.UUID
import org.slf4j.MDC

/**
 * The request id that ties one user action together across Discordia services.
 *
 * Kong sets it on every proxied request. This service keeps it in the logging context while it
 * handles that request or an event published during it, forwards it on calls to other Discordia
 * services, and carries it on events as the AMQP `correlation_id` property.
 */
object RequestCorrelation {
    /** HTTP header that carries the id in both directions. */
    const val HEADER = "X-Request-ID"

    /** Logging-context key; the JSON log member has the same name. */
    const val MDC_KEY = "request_id"

    private val SANE_TOKEN = Regex("^[A-Za-z0-9._-]{8,128}$")

    /** Whether [candidate] is safe to log and to forward as received. */
    fun isValid(candidate: String?): Boolean = candidate != null && SANE_TOKEN.matches(candidate)

    /** Returns [candidate] when it is a sane token, otherwise a new random UUID. */
    fun accepted(candidate: String?): String =
        if (candidate != null && isValid(candidate)) candidate else UUID.randomUUID().toString()

    /** The id bound to the current thread, if any. */
    fun current(): String? = MDC.get(MDC_KEY)

    /** Runs [block] with [requestId] in the logging context and restores what was there before. */
    fun <T> bound(requestId: String, block: () -> T): T {
        val previous = MDC.get(MDC_KEY)
        MDC.put(MDC_KEY, requestId)
        try {
            return block()
        } finally {
            if (previous == null) MDC.remove(MDC_KEY) else MDC.put(MDC_KEY, previous)
        }
    }
}
