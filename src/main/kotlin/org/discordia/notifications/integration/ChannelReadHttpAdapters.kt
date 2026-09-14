package org.discordia.notifications.integration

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
import org.springframework.http.MediaType
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.PropertyNamingStrategies
import tools.jackson.databind.annotation.JsonNaming

/** Applies the configured service-to-service authentication mechanism to a request. */
fun interface InternalRequestAuthenticator {
    fun authenticate(request: HttpRequest.Builder)
}

/** HTTP adapter for the provisional Servers channel-access-decision fixture contract. */
class HttpChannelAccessDecisionAdapter(
    private val endpoint: URI,
    private val client: HttpClient,
    private val responseTimeout: Duration,
    private val authenticator: InternalRequestAuthenticator,
    private val objectMapper: ObjectMapper,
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
        sendJson(
            endpoint = endpoint,
            client = client,
            responseTimeout = responseTimeout,
            authenticator = authenticator,
            objectMapper = objectMapper,
            maxResponseBytes = maxResponseBytes,
            body = body,
        )
}

/** HTTP adapter for the provisional Communications exact-sequence-validation fixture contract. */
class HttpCommittedChannelSequenceAdapter(
    private val endpoint: URI,
    private val client: HttpClient,
    private val responseTimeout: Duration,
    private val authenticator: InternalRequestAuthenticator,
    private val objectMapper: ObjectMapper,
    private val maxResponseBytes: Int = DEFAULT_MAX_RESPONSE_BYTES,
) : CommittedChannelSequencePort {
    init {
        require(maxResponseBytes > 0) { "maxResponseBytes must be positive" }
    }

    override fun confirm(
        request: CommittedChannelSequenceRequest
    ): CommittedChannelSequenceDecision {
        require(request.sequence > 0) { "sequence must be positive" }
        val response =
            sendJson(
                endpoint = endpoint,
                client = client,
                responseTimeout = responseTimeout,
                authenticator = authenticator,
                objectMapper = objectMapper,
                maxResponseBytes = maxResponseBytes,
                body =
                    CommittedSequenceRequest(
                        request.serverId,
                        request.channelId,
                        request.sequence.toString(),
                    ),
            )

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
        val responseFuture =
            client.sendAsync(requestBuilder.build(), boundedByteArrayHandler(maxResponseBytes))
        val response =
            try {
                responseFuture.get(
                    responseTimeout.toMillis().coerceAtLeast(1),
                    TimeUnit.MILLISECONDS,
                )
            } catch (failure: InterruptedException) {
                responseFuture.cancel(true)
                Thread.currentThread().interrupt()
                throw DependencyUnavailableException(failure)
            } catch (failure: TimeoutException) {
                responseFuture.cancel(true)
                throw DependencyUnavailableException(HttpTimeoutException("Request timed out"))
            }
        val bodyBytes = response.body()
        val decodedBody =
            StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bodyBytes))
                .toString()
        return HttpPayload(response.statusCode(), response.headers(), decodedBody)
    } catch (failure: InterruptedException) {
        Thread.currentThread().interrupt()
        throw DependencyUnavailableException(failure)
    } catch (failure: DependencyUnavailableException) {
        throw failure
    } catch (failure: Exception) {
        throw DependencyUnavailableException(failure)
    }
}

private fun boundedByteArrayHandler(maximum: Int): HttpResponse.BodyHandler<ByteArray> =
    HttpResponse.BodyHandler { responseInfo ->
        val contentLength = responseInfo.headers().firstValueAsLong("Content-Length")
        val initialFailure =
            if (contentLength.isPresent && contentLength.asLong > maximum.toLong()) {
                IllegalArgumentException("Owning service response is too large")
            } else {
                null
            }
        BoundedByteArraySubscriber(maximum, initialFailure)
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
private val DECIMAL_PATTERN = Regex("[0-9]+")
