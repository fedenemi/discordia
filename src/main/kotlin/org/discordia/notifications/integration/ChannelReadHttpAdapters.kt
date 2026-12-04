package org.discordia.notifications.integration

import java.io.IOException
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpHeaders
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.net.http.HttpTimeoutException
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CompletionStage
import java.util.concurrent.ExecutionException
import java.util.concurrent.Flow
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import org.discordia.notifications.application.ChannelAccessDecision
import org.discordia.notifications.application.ChannelAccessDecisionPort
import org.discordia.notifications.application.ChannelAccessRequest
import org.discordia.notifications.application.CommittedChannelSequenceDecision
import org.discordia.notifications.application.CommittedChannelSequencePort
import org.discordia.notifications.application.CommittedChannelSequenceRequest
import org.discordia.notifications.application.DependencyUnavailableException
import org.discordia.notifications.application.ServerUnreadVisibilityDecision
import org.discordia.notifications.application.ServerUnreadVisibilityPort
import org.discordia.notifications.application.ServerUnreadVisibilityRequest
import org.discordia.notifications.observability.RequestCorrelation
import org.springframework.http.MediaType
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

/** Applies the configured service-to-service authentication mechanism to a request. */
fun interface InternalRequestAuthenticator {
    fun authenticate(request: HttpRequest.Builder)
}

/**
 * HTTP adapter for the provisional Servers channel-access-decision fixture contract.
 *
 * The decision is a read, so [guard] may repeat it. All attempts share the one [responseTimeout]
 * the single request had before retries existed.
 */
class HttpChannelAccessDecisionAdapter(
    private val endpoint: URI,
    private val client: HttpClient,
    private val responseTimeout: Duration,
    private val authenticator: InternalRequestAuthenticator,
    private val objectMapper: ObjectMapper,
    private val guard: ProviderCallGuard,
    private val maxResponseBytes: Int = DEFAULT_MAX_RESPONSE_BYTES,
) : ChannelAccessDecisionPort {
    init {
        require(maxResponseBytes > 0) { "maxResponseBytes must be positive" }
    }

    override fun decide(request: ChannelAccessRequest): ChannelAccessDecision {
        val response =
            sendJson(ScopedAccessRequest(request.userId, request.serverId, request.channelId))

        return when (response.statusCode) {
            403,
            404 -> ChannelAccessDecision.Denied
            200 -> {
                requireJsonResponse(response)
                decodeAccessDecision(response.body, objectMapper)
            }
            else -> throw unexpectedStatus("Servers")
        }
    }

    private fun sendJson(body: Any): HttpPayload =
        guard.call(System.nanoTime() + responseTimeout.toNanos()) { remaining ->
            sendJson(
                endpoint = endpoint,
                client = client,
                responseTimeout = remaining,
                authenticator = authenticator,
                objectMapper = objectMapper,
                maxResponseBytes = maxResponseBytes,
                body = body,
            )
        }
}

/**
 * HTTP adapter for the provisional paged Servers visibility fixture contract.
 *
 * Each page is a read that [guard] may repeat. An attempt waits at most [responseTimeout], and all
 * pages, attempts and waits together stay inside [unreadDeadline] or the caller's earlier deadline.
 */
class HttpServerUnreadVisibilityAdapter(
    private val endpoint: URI,
    private val client: HttpClient,
    private val responseTimeout: Duration,
    private val unreadDeadline: Duration,
    private val authenticator: InternalRequestAuthenticator,
    private val objectMapper: ObjectMapper,
    private val guard: ProviderCallGuard,
    private val maxResponseBytes: Int = DEFAULT_MAX_RESPONSE_BYTES,
) : ServerUnreadVisibilityPort {
    init {
        require(!responseTimeout.isZero && !responseTimeout.isNegative) {
            "responseTimeout must be positive"
        }
        require(!unreadDeadline.isZero && !unreadDeadline.isNegative) {
            "unreadDeadline must be positive"
        }
        require(maxResponseBytes > 0) { "maxResponseBytes must be positive" }
    }

    override fun visibleTextChannels(
        request: ServerUnreadVisibilityRequest
    ): ServerUnreadVisibilityDecision {
        val deadlineNanos =
            minOf(
                System.nanoTime() + unreadDeadline.toNanos(),
                request.deadlineNanos ?: Long.MAX_VALUE,
            )
        val pages = ServerUnreadPageAccumulator(request.serverId)

        do {
            val response = requestPage(request, pages.cursor, deadlineNanos)
            when (val page = decodePage(response, request.serverId)) {
                ServerUnreadPage.Denied -> return ServerUnreadVisibilityDecision.Denied
                is ServerUnreadPage.Allowed -> pages.accept(page)
            }
        } while (pages.cursor != null)

        return pages.result()
    }

    private fun requestPage(
        request: ServerUnreadVisibilityRequest,
        cursor: String?,
        deadlineNanos: Long,
    ): HttpPayload =
        guard.call(deadlineNanos) { remaining ->
            sendJson(
                endpoint = endpoint,
                client = client,
                responseTimeout = minOf(responseTimeout, remaining),
                authenticator = authenticator,
                objectMapper = objectMapper,
                maxResponseBytes = maxResponseBytes,
                body = serverUnreadRequest(request, cursor),
            )
        }

    private fun decodePage(response: HttpPayload, serverId: UUID): ServerUnreadPage {
        return when (response.statusCode) {
            403,
            404 -> ServerUnreadPage.Denied
            200 -> {
                requireJsonResponse(response)
                decodeServerUnreadPage(response.body, serverId, objectMapper)
            }
            else -> throw unexpectedStatus("Servers")
        }
    }
}

/**
 * HTTP adapter for Communications' authenticated exact committed-sequence contract.
 *
 * The validation is a read, so [guard] may repeat it. All attempts share the one [responseTimeout]
 * the single request had before retries existed.
 */
class HttpCommittedChannelSequenceAdapter(
    private val endpoint: URI,
    private val client: HttpClient,
    private val responseTimeout: Duration,
    private val authenticator: InternalRequestAuthenticator,
    private val objectMapper: ObjectMapper,
    private val guard: ProviderCallGuard,
    private val maxResponseBytes: Int = DEFAULT_MAX_RESPONSE_BYTES,
) : CommittedChannelSequencePort {
    init {
        require(maxResponseBytes > 0) { "maxResponseBytes must be positive" }
    }

    override fun confirm(
        request: CommittedChannelSequenceRequest
    ): CommittedChannelSequenceDecision {
        require(request.sequence > 0) { "sequence must be positive" }
        val body =
            CommittedSequenceRequest(
                request.serverId,
                request.channelId,
                request.sequence.toString(),
            )
        val response =
            guard.call(System.nanoTime() + responseTimeout.toNanos()) { remaining ->
                sendJson(
                    endpoint = endpoint,
                    client = client,
                    responseTimeout = remaining,
                    authenticator = authenticator,
                    objectMapper = objectMapper,
                    maxResponseBytes = maxResponseBytes,
                    body = body,
                )
            }

        return when (response.statusCode) {
            409 -> CommittedChannelSequenceDecision.Rejected
            200 -> {
                requireJsonResponse(response)
                decodeCommittedSequence(
                    response.body,
                    request.serverId,
                    request.channelId,
                    request.sequence,
                    objectMapper,
                )
            }
            else -> throw unexpectedStatus("Communications")
        }
    }
}

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
private data class ScopedAccessRequest(val userId: UUID, val serverId: UUID, val channelId: UUID)

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
private class ServerUnreadPageResponse {
    var allowed: Boolean? = null
    var serverId: String? = null
    var membershipId: String? = null
    var accessVersion: Long? = null
    var textChannelIds: List<String>? = null
    var nextCursor: String? = null
}

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
private data class AccessResponse(
    val allowed: Boolean? = null,
    val serverId: String? = null,
    val membershipId: String? = null,
    val accessVersion: Long? = null,
    val textChannel: Boolean? = null,
)

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
private data class CommittedSequenceRequest(
    val serverId: UUID,
    val channelId: UUID,
    val sequence: String,
)

@JsonNaming(PropertyNamingStrategies.SnakeCaseStrategy::class)
private data class CommittedSequenceResponse(
    val committed: Boolean? = null,
    val serverId: String? = null,
    val channelId: String? = null,
    val sequence: String? = null,
)

private data class HttpPayload(val statusCode: Int, val headers: HttpHeaders, val body: String)

private sealed interface ServerUnreadPage {
    data object Denied : ServerUnreadPage

    data class Allowed(
        val membershipId: UUID,
        val accessVersion: Long,
        val textChannelIds: List<UUID>,
        val nextCursor: String?,
    ) : ServerUnreadPage
}

private class ServerUnreadPageAccumulator(private val serverId: UUID) {
    private val seenCursors = mutableSetOf<String>()
    private val channelIds = linkedSetOf<UUID>()
    var cursor: String? = null
        private set

    private var membershipId: UUID? = null
    private var accessVersion: Long? = null

    fun accept(page: ServerUnreadPage.Allowed) {
        if (membershipId == null) {
            membershipId = page.membershipId
        } else {
            require(membershipId == page.membershipId) {
                "Servers changed membership identity between pages"
            }
        }
        if (accessVersion == null) {
            accessVersion = page.accessVersion
        } else {
            require(accessVersion == page.accessVersion) {
                "Servers changed access version between pages"
            }
        }
        page.textChannelIds.forEach { channelId ->
            require(channelIds.add(channelId)) { "Servers repeated a channel between pages" }
        }
        page.nextCursor?.let { nextCursor ->
            require(seenCursors.add(nextCursor)) { "Servers repeated a page cursor" }
        }
        cursor = page.nextCursor
    }

    fun result(): ServerUnreadVisibilityDecision.Allowed =
        ServerUnreadVisibilityDecision.Allowed(
            serverId = serverId,
            membershipId = requireNotNull(membershipId),
            accessVersion = requireNotNull(accessVersion),
            textChannelIds = channelIds.toList(),
        )
}

private fun serverUnreadRequest(
    request: ServerUnreadVisibilityRequest,
    cursor: String?,
): Map<String, Any> =
    linkedMapOf<String, Any>(
            "user_id" to request.userId,
            "server_id" to request.serverId,
            "limit" to MAX_CHANNEL_PAGE_SIZE,
        )
        .also { body -> cursor?.let { body["cursor"] = it } }

private fun decodeServerUnreadPage(
    body: String,
    expectedServerId: UUID,
    objectMapper: ObjectMapper,
): ServerUnreadPage =
    try {
        val response = objectMapper.readValue(body, ServerUnreadPageResponse::class.java)
        when (response.allowed) {
            false -> ServerUnreadPage.Denied
            true -> {
                val serverId = requireCanonicalUuid(response.serverId)
                require(serverId == expectedServerId) {
                    "Servers returned a different server identity"
                }
                val membershipId = requireCanonicalUuid(response.membershipId)
                val accessVersion = requireNotNull(response.accessVersion)
                require(accessVersion > 0) { "access_version must be positive" }
                val rawChannelIds = requireNotNull(response.textChannelIds)
                require(rawChannelIds.size <= MAX_CHANNEL_PAGE_SIZE) {
                    "Servers returned too many channel IDs"
                }
                val channelIds = rawChannelIds.map(::requireCanonicalUuid)
                require(channelIds.size == channelIds.toSet().size) {
                    "Servers repeated a channel within a page"
                }
                response.nextCursor?.let(::requireValidCursor)
                ServerUnreadPage.Allowed(
                    membershipId = membershipId,
                    accessVersion = accessVersion,
                    textChannelIds = channelIds,
                    nextCursor = response.nextCursor,
                )
            }
            null -> throw IllegalArgumentException("Missing allowed decision")
        }
    } catch (failure: RuntimeException) {
        throw DependencyUnavailableException(failure)
    }

private fun requireValidCursor(cursor: String) {
    require(cursor.isNotBlank()) { "Cursor must not be blank" }
    require(cursor.length <= MAX_CURSOR_LENGTH) { "Cursor is too long" }
    require(cursor.none(Char::isISOControl)) { "Cursor contains a control character" }
}

private fun decodeAccessDecision(body: String, objectMapper: ObjectMapper): ChannelAccessDecision =
    try {
        val response = objectMapper.readValue(body, AccessResponse::class.java)
        when (response.allowed) {
            false -> ChannelAccessDecision.Denied
            true -> {
                val serverId = requireCanonicalUuid(response.serverId)
                val membershipId = requireCanonicalUuid(response.membershipId)
                val accessVersion = requireNotNull(response.accessVersion)
                require(accessVersion > 0) { "access_version must be positive" }
                require(response.textChannel == true) {
                    "access decision is not for a text channel"
                }
                ChannelAccessDecision.Allowed(serverId, membershipId, accessVersion)
            }
            null -> throw IllegalArgumentException("Missing allowed decision")
        }
    } catch (failure: RuntimeException) {
        throw DependencyUnavailableException(failure)
    }

private fun decodeCommittedSequence(
    body: String,
    expectedServerId: UUID,
    expectedChannelId: UUID,
    expectedSequence: Long,
    objectMapper: ObjectMapper,
): CommittedChannelSequenceDecision =
    try {
        val response = objectMapper.readValue(body, CommittedSequenceResponse::class.java)
        when (response.committed) {
            false -> CommittedChannelSequenceDecision.Rejected
            true -> {
                val serverId = requireCanonicalUuid(response.serverId)
                val channelId = requireCanonicalUuid(response.channelId)
                val sequence = parsePositiveDecimal(requireNotNull(response.sequence))
                CommittedChannelSequenceDecision.Committed(serverId, channelId, sequence).also {
                    require(serverId == expectedServerId) { "server identity did not echo" }
                    require(channelId == expectedChannelId) { "channel identity did not echo" }
                    require(sequence == expectedSequence) { "sequence did not echo" }
                }
            }
            null -> throw IllegalArgumentException("Missing committed decision")
        }
    } catch (failure: RuntimeException) {
        throw DependencyUnavailableException(failure)
    }

private fun requireCanonicalUuid(value: String?): UUID {
    val raw = requireNotNull(value) { "Missing UUID" }
    val uuid = UUID.fromString(raw)
    require(uuid.toString() == raw) { "UUID is not canonical" }
    return uuid
}

private fun parsePositiveDecimal(value: String): Long {
    require(DECIMAL_PATTERN.matches(value)) { "Invalid decimal sequence" }
    return value.toLongOrNull()?.takeIf { it > 0 }
        ?: throw IllegalArgumentException("Invalid decimal sequence")
}

private fun unexpectedStatus(service: String): DependencyUnavailableException =
    DependencyUnavailableException(IllegalStateException("$service returned an unexpected status"))

private fun requireJsonResponse(response: HttpPayload) {
    val rawContentType = response.headers.firstValue("Content-Type").orElse(null)
    val contentType = rawContentType?.let {
        runCatching { MediaType.parseMediaType(it) }.getOrNull()
    }
    if (
        contentType?.type != "application" ||
            (contentType.subtype != "json" && !contentType.subtype.endsWith("+json"))
    ) {
        throw DependencyUnavailableException(
            IllegalStateException("Owning service returned a non-JSON response")
        )
    }
}

/**
 * Sends one attempt of a provider read and returns whatever the provider answered.
 *
 * A failed exchange or a 502/503/504 is reported as [TransientProviderFailure] for
 * [ProviderCallGuard]. Every other failure, including an interrupted caller and a response this
 * service refuses to read, is a [DependencyUnavailableException] that must not be retried.
 */
private fun <T> sendJson(
    endpoint: URI,
    client: HttpClient,
    responseTimeout: Duration,
    authenticator: InternalRequestAuthenticator,
    objectMapper: ObjectMapper,
    maxResponseBytes: Int,
    body: T,
): HttpPayload {
    try {
        val requestBuilder =
            HttpRequest.newBuilder(endpoint)
                // FastAPI upstreams use HTTP/1.1 and reject Java's cleartext HTTP/2 upgrade.
                .version(HttpClient.Version.HTTP_1_1)
                .timeout(responseTimeout)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json")
                .POST(
                    HttpRequest.BodyPublishers.ofString(
                        objectMapper.writeValueAsString(body),
                        StandardCharsets.UTF_8,
                    )
                )
        authenticator.authenticate(requestBuilder)
        // The provider logs the same request id, so one user action can be followed across both.
        RequestCorrelation.current()?.let { requestBuilder.header(RequestCorrelation.HEADER, it) }
        val response = exchange(client, requestBuilder.build(), responseTimeout, maxResponseBytes)
        if (response.statusCode() in TRANSIENT_STATUSES) {
            throw TransientProviderFailure(
                IllegalStateException("Owning service returned status ${response.statusCode()}")
            )
        }
        val decodedBody =
            StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(response.body()))
                .toString()
        return HttpPayload(response.statusCode(), response.headers(), decodedBody)
    } catch (failure: InterruptedException) {
        Thread.currentThread().interrupt()
        throw DependencyUnavailableException(failure)
    } catch (failure: TransientProviderFailure) {
        throw failure
    } catch (failure: DependencyUnavailableException) {
        throw failure
    } catch (failure: Exception) {
        throw DependencyUnavailableException(failure)
    }
}

/** Waits for the bounded response and separates network failures from every other failure. */
private fun exchange(
    client: HttpClient,
    request: HttpRequest,
    responseTimeout: Duration,
    maxResponseBytes: Int,
): HttpResponse<ByteArray> {
    val responseFuture = client.sendAsync(request, boundedByteArrayHandler(maxResponseBytes))
    try {
        return responseFuture.get(
            responseTimeout.toMillis().coerceAtLeast(1),
            TimeUnit.MILLISECONDS,
        )
    } catch (failure: InterruptedException) {
        responseFuture.cancel(true)
        Thread.currentThread().interrupt()
        throw DependencyUnavailableException(failure)
    } catch (failure: TimeoutException) {
        responseFuture.cancel(true)
        throw TransientProviderFailure(HttpTimeoutException("Request timed out"))
    } catch (failure: ExecutionException) {
        val cause = failure.cause
        // The body subscriber rejects an oversized answer with IllegalArgumentException; only an
        // I/O failure means the exchange itself did not complete.
        if (cause is IOException) throw TransientProviderFailure(cause)
        throw DependencyUnavailableException(failure)
    }
}

private fun boundedByteArrayHandler(maximum: Int): HttpResponse.BodyHandler<ByteArray> =
    HttpResponse.BodyHandler { responseInfo ->
        val contentLength = responseInfo.headers().firstValueAsLong("Content-Length")
        when {
            // A gateway error page is never decoded, so its size must not hide the status.
            responseInfo.statusCode() in TRANSIENT_STATUSES ->
                HttpResponse.BodySubscribers.replacing(ByteArray(0))
            contentLength.isPresent && contentLength.asLong > maximum.toLong() ->
                BoundedByteArraySubscriber(
                    maximum,
                    IllegalArgumentException("Owning service response is too large"),
                )
            else -> BoundedByteArraySubscriber(maximum)
        }
    }

private class BoundedByteArraySubscriber(
    private val maximum: Int,
    initialFailure: Throwable? = null,
) : HttpResponse.BodySubscriber<ByteArray> {
    private val lock = Any()
    private val body = CancellableBodyFuture<ByteArray> { cancelSubscription() }
    private var subscription: Flow.Subscription? = null
    private var terminated = false
    private var totalBytes = 0L
    private var storage = ByteArray(minOf(maximum, INITIAL_BUFFER_BYTES))

    init {
        require(maximum > 0) { "maximum must be positive" }
        initialFailure?.let {
            terminated = true
            body.completeExceptionally(it)
        }
    }

    override fun onSubscribe(newSubscription: Flow.Subscription) {
        val cancel =
            synchronized(lock) {
                if (terminated || subscription != null) {
                    true
                } else {
                    subscription = newSubscription
                    false
                }
            }

        if (cancel) {
            newSubscription.cancel()
        } else {
            runCatching { newSubscription.request(1) }.onFailure(::fail)
        }
    }

    override fun onNext(item: List<ByteBuffer>) {
        var nextSubscription: Flow.Subscription? = null
        var failure: RuntimeException? = null

        synchronized(lock) {
            if (terminated) return
            try {
                checkNotNull(subscription) { "Body subscription was not initialized" }
                append(item)
                nextSubscription = subscription
            } catch (caught: RuntimeException) {
                terminated = true
                nextSubscription = subscription
                failure = caught
            }
        }

        failure?.let {
            nextSubscription?.cancel()
            body.completeExceptionally(it)
            return
        }

        runCatching { nextSubscription?.request(1) }.onFailure(::fail)
    }

    override fun onError(failure: Throwable) {
        fail(failure)
    }

    override fun onComplete() {
        var result: ByteArray? = null
        val complete =
            synchronized(lock) {
                if (terminated) {
                    false
                } else {
                    terminated = true
                    result = storage.copyOf(totalBytes.toInt())
                    true
                }
            }
        if (complete) body.complete(checkNotNull(result))
    }

    override fun getBody(): CompletionStage<ByteArray> = body

    private fun append(buffers: List<ByteBuffer>) {
        var nextTotal = totalBytes
        for (buffer in buffers) {
            val remaining = buffer.remaining().toLong()
            if (remaining > maximum.toLong() - nextTotal) {
                throw IllegalArgumentException("Owning service response is too large")
            }
            nextTotal += remaining
        }

        ensureCapacity(nextTotal.toInt())
        var offset = totalBytes.toInt()
        for (buffer in buffers) {
            val count = buffer.remaining()
            buffer.get(storage, offset, count)
            offset += count
        }
        totalBytes = nextTotal
    }

    private fun ensureCapacity(required: Int) {
        if (required <= storage.size) return

        var capacity = storage.size
        while (capacity < required) {
            val doubled = minOf(maximum.toLong(), capacity.toLong() * 2)
            capacity = maxOf(required.toLong(), doubled).toInt()
        }
        storage = storage.copyOf(capacity)
    }

    private fun fail(failure: Throwable) {
        var upstream: Flow.Subscription? = null
        val complete =
            synchronized(lock) {
                if (terminated) {
                    false
                } else {
                    terminated = true
                    upstream = subscription
                    true
                }
            }
        if (complete) {
            upstream?.cancel()
            body.completeExceptionally(failure)
        }
    }

    private fun cancelSubscription() {
        var upstream: Flow.Subscription? = null
        val cancel =
            synchronized(lock) {
                if (terminated) {
                    false
                } else {
                    terminated = true
                    upstream = subscription
                    true
                }
            }
        if (cancel) upstream?.cancel()
    }

    private companion object {
        private const val INITIAL_BUFFER_BYTES = 8 * 1024
    }
}

private class CancellableBodyFuture<T>(private val onCancel: () -> Unit) : CompletableFuture<T>() {
    override fun cancel(mayInterruptIfRunning: Boolean): Boolean {
        onCancel()
        return super.cancel(mayInterruptIfRunning)
    }
}

private const val DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024
private const val MAX_CHANNEL_PAGE_SIZE = 100
private const val MAX_CURSOR_LENGTH = 2_048
private val DECIMAL_PATTERN = Regex("[0-9]+")

/** Statuses a gateway or a starting provider returns; the same read may succeed moments later. */
private val TRANSIENT_STATUSES = setOf(502, 503, 504)
