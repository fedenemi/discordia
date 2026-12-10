package org.discordia.notifications.application

import java.time.Duration
import java.time.Instant
import java.util.UUID
import org.discordia.notifications.contract.DirectMessageCreatedEvent
import org.discordia.notifications.contract.DirectMessageCreatedPayload
import org.discordia.notifications.contract.PrivateCallRingEndedPayload
import org.discordia.notifications.contract.PrivateCallRingOutcome
import org.discordia.notifications.contract.PrivateCallRingingPayload
import org.slf4j.LoggerFactory
import org.springframework.context.annotation.Profile
import org.springframework.dao.DataAccessException
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional

/**
 * Push work older than this is dropped instead of sent. A notice about a mention or private message
 * from long ago is noise once the person has had time to open the app, and the bound also keeps a
 * backlog created during a broker or provider outage from flooding devices after recovery.
 */
val PUSH_MAX_AGE: Duration = Duration.ofMinutes(10)

/** Each account keeps at most this many installations; older registrations are evicted. */
const val PUSH_MAX_DEVICES_PER_USER = 10

/** Client runtime that produced an FCM registration token; it selects the FCM message shape. */
enum class PushPlatform(val wire: String) {
    ANDROID("android"),
    WEB("web");

    companion object {
        fun fromWire(value: String): PushPlatform? = entries.singleOrNull { it.wire == value }
    }
}

/** What a push notice is about; the client uses it to choose a navigation target. */
enum class PushKind(val wire: String) {
    MENTION("mention"),
    DIRECT_MESSAGE("direct_message"),

    /** A private call is ringing. The notice is useless once the call's ring deadline passed. */
    CALL("call"),

    /** A private call stopped ringing; this notice replaces the ringing one on the device. */
    CALL_ENDED("call_ended"),
}

/** One installation's current FCM token, bound to the authenticated user and session. */
data class PushRegistration(
    val userId: UUID,
    val sessionId: UUID,
    val installationId: UUID,
    val platform: PushPlatform,
    val token: String,
)

/**
 * Account switch and device registrations owned by Notifications.
 *
 * Every method acts only on rows of the given user, which always comes from Gateway-trusted headers
 * or a Users-owned event; request bodies never select whose devices change.
 */
interface PushRegistrationStore {
    fun isEnabled(userId: UUID): Boolean

    fun setEnabled(userId: UUID, enabled: Boolean)

    fun register(registration: PushRegistration)

    fun unregister(userId: UUID, installationId: UUID)

    fun revokeSession(userId: UUID, sessionId: UUID): Int
}

/**
 * Records push work inside the caller's intake transaction, so a notice exists exactly when the
 * source fact it announces was committed locally. Implementations evaluate the current policy and
 * return how many device deliveries were created.
 */
interface PushDeliveryRecorder {
    fun recordMentions(
        serverId: UUID,
        channelId: UUID,
        messageId: UUID,
        sequence: Long,
        occurredAt: Instant,
        membershipIds: List<UUID>,
    ): Int

    fun recordDirectMessage(payload: DirectMessageCreatedPayload): Int

    /** Queues a ringing notice per callee device, unless the call already has a delivery. */
    fun recordCallRinging(payload: PrivateCallRingingPayload): Int

    /** Replaces each callee device's delivery for the call with its ring-ended notice. */
    fun recordCallRingEnded(payload: PrivateCallRingEndedPayload): Int
}

/**
 * Content-free description of one FCM request for one device.
 *
 * For the two call kinds [messageId] holds the call ID (the replace tag shared by the ringing
 * notice and the one that ends it), [authorId] the caller and [callOutcome] why ringing stopped.
 */
data class PushNotice(
    val installationId: UUID,
    val messageId: UUID,
    val platform: PushPlatform,
    val token: String,
    val kind: PushKind,
    val serverId: UUID? = null,
    val channelId: UUID? = null,
    val conversationId: UUID? = null,
    val authorId: UUID? = null,
    val callOutcome: PrivateCallRingOutcome? = null,
)

/** Result of trying to claim the next due delivery. */
sealed interface PushClaim {
    /** No delivery is due. */
    data object Empty : PushClaim

    /** A due delivery was stale, exhausted or no longer permitted and was discarded. */
    data object Discarded : PushClaim

    /** A permitted delivery is leased to this worker for [attempt]. */
    data class Ready(val notice: PushNotice, val attempt: Int) : PushClaim
}

/** Durable queue of pending device deliveries. */
interface PushDeliveryStore {
    fun claimNext(lease: Duration): PushClaim

    fun complete(notice: PushNotice, attempt: Int)

    fun retry(notice: PushNotice, attempt: Int, delay: Duration)

    fun removeDevice(notice: PushNotice)
}

/** Provider outcome classes that change what Notifications does next. */
enum class PushSendResult {
    /** FCM accepted the request; display on the device is not guaranteed. */
    SENT,

    /** FCM reports the token as unknown, malformed or owned by another sender. */
    INVALID_TOKEN,

    /** Rate limit, provider/transport failure or credential problem; try again later. */
    RETRYABLE,
}

/** External provider boundary. Implementations must never log the token or credentials. */
fun interface PushSender {
    fun send(notice: PushNotice): PushSendResult
}

/**
 * Records direct-message push work in one transaction that commits before the AMQP listener
 * acknowledges the delivery; a crash before commit leaves the event for redelivery.
 */
@Service
@Profile("!migration")
class DirectMessagePush(private val recorder: PushDeliveryRecorder) {
    @Transactional
    fun handle(event: DirectMessageCreatedEvent): Int = recorder.recordDirectMessage(event.payload)
}

/**
 * Records private-call ringing push work, one transaction per event, committed before the AMQP
 * listener acknowledges the delivery.
 *
 * Communications already decided that the call may exist (conversation membership and the Users
 * contact decision), so a blocked caller never reaches this point. Notifications only applies the
 * callee's account push switch, the ring deadline and the registered devices. It never learns or
 * decides call state: accepting and rejecting stay on the authenticated Communications socket.
 */
@Service
@Profile("!migration")
class PrivateCallPush(private val recorder: PushDeliveryRecorder) {
    @Transactional
    fun ringing(payload: PrivateCallRingingPayload): Int = recorder.recordCallRinging(payload)

    @Transactional
    fun ringEnded(payload: PrivateCallRingEndedPayload): Int = recorder.recordCallRingEnded(payload)
}

/**
 * HTTP-facing use cases for the account switch and device registrations.
 *
 * Persistence failures become [DependencyUnavailableException] so controllers return a sanitized
 * 503 instead of leaking SQL details; validation already happened at the transport boundary.
 */
class PushPreferences(private val store: PushRegistrationStore) {
    fun isEnabled(userId: UUID): Boolean = guarded { store.isEnabled(userId) }

    fun setEnabled(userId: UUID, enabled: Boolean): Boolean = guarded {
        store.setEnabled(userId, enabled)
        logger.info("Push switch stored: user_id={} enabled={}", userId, enabled)
        enabled
    }

    fun register(registration: PushRegistration) = guarded {
        store.register(registration)
        logger.info(
            "Push device registered: user_id={} installation_id={} platform={}",
            registration.userId,
            registration.installationId,
            registration.platform.wire,
        )
    }

    fun unregister(userId: UUID, installationId: UUID) = guarded {
        store.unregister(userId, installationId)
        logger.info(
            "Push device unregistered: user_id={} installation_id={}",
            userId,
            installationId,
        )
    }

    private fun <T> guarded(action: () -> T): T =
        try {
            action()
        } catch (failure: DataAccessException) {
            throw DependencyUnavailableException(failure)
        }

    private companion object {
        private val logger = LoggerFactory.getLogger(PushPreferences::class.java)
    }
}

/**
 * Delivers one pending notice per call: claim with a lease, send outside any transaction, then
 * record the outcome.
 *
 * The store re-checks the persisted policy while claiming, so a mute, mode change, departure,
 * switch-off or unregistration that committed after intake still prevents the send. The claim's
 * lease (not a held row lock) protects the network call: if this process crashes after FCM accepted
 * the request but before [PushDeliveryStore.complete], another worker resends after the lease. That
 * duplicate is tolerated because every notice carries the message ID as its replace tag. Outcomes
 * are recorded only for the attempt this worker claimed, so a late completion cannot erase a newer
 * attempt's state.
 */
class PushDelivery(
    private val store: PushDeliveryStore,
    private val sender: PushSender,
    private val lease: Duration = Duration.ofSeconds(30),
) {
    /** Returns false only when no delivery was due. */
    fun deliverNext(): Boolean {
        val claim = store.claimNext(lease)
        if (claim !is PushClaim.Ready) return claim != PushClaim.Empty
        when (sender.send(claim.notice)) {
            PushSendResult.SENT -> store.complete(claim.notice, claim.attempt)
            PushSendResult.INVALID_TOKEN -> store.removeDevice(claim.notice)
            PushSendResult.RETRYABLE ->
                RETRY_DELAYS.getOrNull(claim.attempt - 1)?.let {
                    store.retry(claim.notice, claim.attempt, it)
                } ?: store.complete(claim.notice, claim.attempt)
        }
        return true
    }

    companion object {
        /** Backoff after attempts 1–3; a fourth failure drops the notice. */
        val RETRY_DELAYS: List<Duration> =
            listOf(Duration.ofSeconds(5), Duration.ofSeconds(30), Duration.ofMinutes(2))
    }
}
