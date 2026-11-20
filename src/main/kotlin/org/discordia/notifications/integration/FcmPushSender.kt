package org.discordia.notifications.integration

import java.io.IOException
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.charset.StandardCharsets
import java.security.KeyFactory
import java.security.PrivateKey
import java.security.Signature
import java.security.spec.PKCS8EncodedKeySpec
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.util.Base64
import org.discordia.notifications.application.PushKind
import org.discordia.notifications.application.PushNotice
import org.discordia.notifications.application.PushPlatform
import org.discordia.notifications.application.PushSendResult
import org.discordia.notifications.application.PushSender
import org.slf4j.LoggerFactory
import tools.jackson.databind.JsonNode
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.json.JsonMapper

/**
 * Firebase service-account credential decoded from its Base64 deployment value.
 *
 * Only the four fields needed for the OAuth JWT-bearer grant are kept. The private key signs
 * short-lived assertions; disclosure would let anyone send notices to every device of the Firebase
 * project, so [toString] never includes it and parsing errors never echo the input.
 */
class FcmServiceAccount
private constructor(
    val projectId: String,
    val clientEmail: String,
    val privateKey: PrivateKey,
    val tokenUri: URI,
) {
    override fun toString(): String = "FcmServiceAccount(projectId=$projectId)"

    companion object {
        private val PROJECT_ID = Regex("^[a-z0-9-]{1,100}$")
        private val reader: ObjectMapper = JsonMapper.builder().build()

        /** Decodes and validates the credential; failures carry no credential text. */
        fun parse(base64: String): FcmServiceAccount {
            val json =
                try {
                    reader.readTree(Base64.getDecoder().decode(base64.trim()))
                } catch (_: Exception) {
                    throw IllegalArgumentException("Service account is not Base64 JSON")
                }
            fun field(name: String): String =
                json.get(name)?.takeIf(JsonNode::isString)?.asString()
                    ?: throw IllegalArgumentException("Service account lacks $name")
            val projectId = field("project_id")
            require(PROJECT_ID.matches(projectId)) { "Invalid project_id" }
            val email = field("client_email")
            require(email.isNotBlank() && email.none(Char::isISOControl)) { "Invalid client_email" }
            val tokenUri =
                json.get("token_uri")?.asString() ?: "https://oauth2.googleapis.com/token"
            require(isAllowedEndpoint(tokenUri)) { "Invalid token_uri" }
            return FcmServiceAccount(projectId, email, rsaKey(field("private_key")), URI(tokenUri))
        }

        /** HTTPS endpoints only; plain HTTP is accepted solely for loopback test stubs. */
        fun isAllowedEndpoint(value: String): Boolean =
            runCatching { URI(value) }
                .getOrNull()
                ?.let {
                    it.isAbsolute &&
                        !it.host.isNullOrBlank() &&
                        it.userInfo == null &&
                        it.query == null &&
                        it.fragment == null &&
                        (it.scheme == "https" ||
                            (it.scheme == "http" && it.host in setOf("127.0.0.1", "localhost")))
                } == true

        private fun rsaKey(pem: String): PrivateKey =
            try {
                val body =
                    pem.replace("\\n", "\n")
                        .lineSequence()
                        .filterNot { it.startsWith("-----") }
                        .joinToString("")
                        .trim()
                KeyFactory.getInstance("RSA")
                    .generatePrivate(PKCS8EncodedKeySpec(Base64.getMimeDecoder().decode(body)))
            } catch (_: Exception) {
                throw IllegalArgumentException("Invalid private_key")
            }
    }
}

/** The provider could not issue or use an access token; the delivery is retried later. */
class FcmCredentialException(message: String) : RuntimeException(message)

/**
 * Mints and caches OAuth access tokens for FCM using the JWT-bearer grant (RFC 7523).
 *
 * A signed assertion naming the service account and the `firebase.messaging` scope is exchanged at
 * the account's token URI. The token is reused until one minute before expiry and dropped when FCM
 * answers 401, so a rotated credential recovers on the next attempt. Calls are bounded by the
 * shared HTTP client timeouts and serialized; the single delivery worker is the only caller.
 */
class FcmAccessTokens(
    private val account: FcmServiceAccount,
    private val client: HttpClient,
    private val mapper: ObjectMapper,
    private val requestTimeout: Duration,
    private val clock: Clock = Clock.systemUTC(),
) {
    private var cached: String? = null
    private var expiresAt: Instant = Instant.EPOCH

    @Synchronized
    fun current(): String {
        val now = clock.instant()
        cached
            ?.takeIf { now.isBefore(expiresAt.minusSeconds(60)) }
            ?.let {
                return it
            }
        val response =
            client.send(
                HttpRequest.newBuilder(account.tokenUri)
                    .timeout(requestTimeout)
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .POST(HttpRequest.BodyPublishers.ofString(form(assertion(now))))
                    .build(),
                HttpResponse.BodyHandlers.ofInputStream(),
            )
        val body = response.body().use { it.readNBytes(MAX_RESPONSE_BYTES) }
        if (response.statusCode() != 200)
            throw FcmCredentialException("Token endpoint returned ${response.statusCode()}")
        val json = runCatching { mapper.readTree(body) }.getOrNull()
        val token = json?.get("access_token")?.takeIf(JsonNode::isString)?.asString()
        val lifetime = json?.get("expires_in")?.takeIf(JsonNode::isIntegralNumber)?.asLong()
        if (token.isNullOrBlank() || token.any { it.code !in 0x21..0x7e } || lifetime == null)
            throw FcmCredentialException("Token endpoint returned an unusable token")
        cached = token
        expiresAt = now.plusSeconds(lifetime.coerceIn(60, 3600))
        return token
    }

    @Synchronized
    fun invalidate() {
        cached = null
    }

    private fun assertion(now: Instant): String {
        val encoder = Base64.getUrlEncoder().withoutPadding()
        fun encode(value: Any) = encoder.encodeToString(mapper.writeValueAsBytes(value))
        val header = encode(mapOf("alg" to "RS256", "typ" to "JWT"))
        val claims =
            encode(
                mapOf(
                    "iss" to account.clientEmail,
                    "scope" to SCOPE,
                    "aud" to account.tokenUri.toString(),
                    "iat" to now.epochSecond,
                    "exp" to now.epochSecond + 3600,
                )
            )
        val signature =
            Signature.getInstance("SHA256withRSA").run {
                initSign(account.privateKey)
                update("$header.$claims".toByteArray(StandardCharsets.US_ASCII))
                sign()
            }
        return "$header.$claims.${encoder.encodeToString(signature)}"
    }

    private fun form(assertion: String) =
        "grant_type=" +
            URLEncoder.encode(GRANT_TYPE, StandardCharsets.UTF_8) +
            "&assertion=" +
            URLEncoder.encode(assertion, StandardCharsets.UTF_8)

    private companion object {
        const val SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
        const val GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer"
        const val MAX_RESPONSE_BYTES = 64 * 1024
    }
}

/**
 * Sends one content-free notice per device through FCM HTTP v1.
 *
 * Android receives a `notification` message on the `discordia-activity` channel so the system can
 * show it while the app is closed. Web receives a data-only message that the service worker shows
 * only without a visible app window. Both carry the message ID as replace tag, which turns an
 * at-least-once resend into an in-place update.
 *
 * A ringing call uses the same two shapes on the `discordia-calls` channel, whose sound is the
 * ringtone, with a 30-second lifetime so FCM never delivers it to a device that comes back online
 * after the ring. Its ended notice goes to the silent `discordia-call-status` channel with the same
 * call ID as tag: Android then replaces the ringing notification itself, which stops the ring even
 * when the app is closed and no application code can run. Neither names the caller. The adapter
 * classifies FCM's documented error codes rather than HTTP statuses: only `UNREGISTERED`,
 * `INVALID_ARGUMENT` and `SENDER_ID_MISMATCH` mark the token invalid, so a misconfigured project
 * (for example a wrong project ID returning 404 without an FCM error code) is retried instead of
 * deleting every registration. Tokens, access tokens and response bodies are never logged.
 */
class FcmPushSender(
    account: FcmServiceAccount,
    private val tokens: FcmAccessTokens,
    private val client: HttpClient,
    private val mapper: ObjectMapper,
    baseUrl: URI,
    private val requestTimeout: Duration,
) : PushSender {
    private val endpoint = URI("$baseUrl/v1/projects/${account.projectId}/messages:send")
    private val logger = LoggerFactory.getLogger(FcmPushSender::class.java)

    override fun send(notice: PushNotice): PushSendResult =
        try {
            val response =
                client.send(
                    HttpRequest.newBuilder(endpoint)
                        .timeout(requestTimeout)
                        .header("Authorization", "Bearer ${tokens.current()}")
                        .header("Content-Type", "application/json; charset=UTF-8")
                        .POST(
                            HttpRequest.BodyPublishers.ofByteArray(
                                mapper.writeValueAsBytes(body(notice))
                            )
                        )
                        .build(),
                    HttpResponse.BodyHandlers.ofInputStream(),
                )
            val payload = response.body().use { it.readNBytes(MAX_RESPONSE_BYTES) }
            classify(response.statusCode(), payload)
        } catch (failure: InterruptedException) {
            Thread.currentThread().interrupt()
            PushSendResult.RETRYABLE
        } catch (failure: IOException) {
            logger.warn("FCM request failed: {}", failure.javaClass.simpleName)
            PushSendResult.RETRYABLE
        } catch (failure: FcmCredentialException) {
            logger.warn("FCM access token unavailable: {}", failure.message)
            PushSendResult.RETRYABLE
        }

    private fun classify(status: Int, payload: ByteArray): PushSendResult {
        if (status == 200) return PushSendResult.SENT
        if (status == 401) tokens.invalidate()
        val code = runCatching { errorCode(mapper.readTree(payload)) }.getOrNull()
        if (code in INVALID_TOKEN_CODES) {
            logger.info("FCM rejected a device registration: {}", code)
            return PushSendResult.INVALID_TOKEN
        }
        logger.warn("FCM delivery will be retried: status={} code={}", status, code)
        return PushSendResult.RETRYABLE
    }

    private fun errorCode(json: JsonNode): String? =
        json.get("error")?.get("details")?.firstNotNullOfOrNull { detail ->
            detail
                .takeIf { it.get("@type")?.asString()?.endsWith(".FcmError") == true }
                ?.get("errorCode")
                ?.asString()
        }

    private fun body(notice: PushNotice): Map<String, Any> {
        val shape = shape(notice)
        val data = data(notice)
        val message: Map<String, Any> =
            when (notice.platform) {
                PushPlatform.ANDROID ->
                    mapOf(
                        "token" to notice.token,
                        "notification" to mapOf("title" to TITLE, "body" to shape.text),
                        "data" to data,
                        "android" to
                            mapOf(
                                "priority" to "HIGH",
                                "ttl" to "${shape.ttlSeconds}s",
                                "notification" to
                                    mapOf(
                                        "channel_id" to shape.androidChannel,
                                        "tag" to notice.messageId.toString(),
                                    ),
                            ),
                    )
                PushPlatform.WEB ->
                    mapOf(
                        "token" to notice.token,
                        "data" to data + mapOf("title" to TITLE, "body" to shape.text),
                        "webpush" to
                            mapOf(
                                "headers" to
                                    mapOf("TTL" to "${shape.ttlSeconds}", "Urgency" to "high")
                            ),
                    )
            }
        return mapOf("message" to message)
    }

    /** Identifiers only: the client navigates with them and its own owners authorize the view. */
    private fun data(notice: PushNotice): Map<String, String> {
        val id = notice.messageId.toString()
        val data = linkedMapOf("type" to notice.kind.wire)
        when (notice.kind) {
            PushKind.MENTION -> {
                data["message_id"] = id
                data["server_id"] = notice.serverId.toString()
                data["channel_id"] = notice.channelId.toString()
            }
            PushKind.DIRECT_MESSAGE -> {
                data["message_id"] = id
                data["conversation_id"] = notice.conversationId.toString()
                data["author_id"] = notice.authorId.toString()
            }
            PushKind.CALL,
            PushKind.CALL_ENDED -> {
                data["call_id"] = id
                data["conversation_id"] = notice.conversationId.toString()
                data["caller_id"] = notice.authorId.toString()
                notice.callOutcome?.let { data["outcome"] = it.wire }
            }
        }
        return data
    }

    private fun shape(notice: PushNotice): Shape =
        when (notice.kind) {
            PushKind.MENTION -> Shape(MENTION_TEXT, ANDROID_CHANNEL, NOTICE_TTL_SECONDS)
            PushKind.DIRECT_MESSAGE ->
                Shape(DIRECT_MESSAGE_TEXT, ANDROID_CHANNEL, NOTICE_TTL_SECONDS)
            PushKind.CALL -> Shape(CALL_TEXT, CALLS_CHANNEL, RING_TTL_SECONDS)
            PushKind.CALL_ENDED ->
                Shape(
                    if (notice.callOutcome?.missed == true) MISSED_CALL_TEXT else ENDED_CALL_TEXT,
                    CALL_STATUS_CHANNEL,
                    NOTICE_TTL_SECONDS,
                )
        }

    /** What differs between notice kinds: visible text, Android channel and provider lifetime. */
    private data class Shape(val text: String, val androidChannel: String, val ttlSeconds: Int)

    private companion object {
        const val TITLE = "Discordia"
        const val MENTION_TEXT = "Nueva mención"
        const val DIRECT_MESSAGE_TEXT = "Nuevo mensaje directo"
        const val ANDROID_CHANNEL = "discordia-activity"
        const val CALL_TEXT = "Llamada entrante"
        const val MISSED_CALL_TEXT = "Llamada perdida"
        const val ENDED_CALL_TEXT = "Llamada finalizada"
        const val CALLS_CHANNEL = "discordia-calls"
        const val CALL_STATUS_CHANNEL = "discordia-call-status"
        const val NOTICE_TTL_SECONDS = 600

        /** Matches the fixed Communications ring deadline: a later ring announces nothing. */
        const val RING_TTL_SECONDS = 30
        const val MAX_RESPONSE_BYTES = 64 * 1024
        val INVALID_TOKEN_CODES = setOf("UNREGISTERED", "INVALID_ARGUMENT", "SENDER_ID_MISMATCH")
    }
}
