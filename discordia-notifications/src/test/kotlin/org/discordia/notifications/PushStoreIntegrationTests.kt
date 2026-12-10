package org.discordia.notifications

import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.config.PushProperties
import org.discordia.notifications.contract.*
import org.discordia.notifications.health.SchemaHealthIndicator
import org.discordia.notifications.persistence.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.boot.health.contributor.Status

/** Real PostgreSQL proves ownership moves, policy evaluation, leases and lifecycle cleanup. */
@Timeout(120)
class PushStoreIntegrationTests {
    @Test
    fun registrationsMoveBetweenAccountsAreBoundedAndFollowSessionRevocation() = database { db ->
        val other = UUID.randomUUID()
        register(db, INSTALLATION, "token-a")
        register(db, INSTALLATION, "token-b") // Token refresh keeps one row.
        assertEquals(listOf("token-b"), tokens(db, USER))
        recordDirectMessage(db)
        assertEquals(1, pending(db))
        register(db, UUID.randomUUID(), "token-b", user = other) // Shared device, new account.
        assertEquals(emptyList(), tokens(db, USER))
        assertEquals(0, pending(db), "the previous account's queued notice must not move")
        val reinstall = UUID.randomUUID()
        register(db, reinstall, "token-b", user = other)
        assertEquals(1, count(db, "push_devices"))
        repeat(11) { register(db, UUID.randomUUID(), "bulk-$it", user = other) }
        assertEquals(10, tokens(db, other).size)
        assertFalse("token-b" in tokens(db, other), "the oldest installation is evicted")
        val registrations = PostgresPushRegistrationStore(db.namedJdbc)
        val anyInstallation =
            db.jdbc.queryForObject(
                "SELECT installation_id FROM push_devices LIMIT 1",
                UUID::class.java,
            )!!
        registrations.unregister(USER, anyInstallation) // Not the caller's device: quiet no-op.
        assertEquals(10, count(db, "push_devices"))
        assertEquals(10, registrations.revokeSession(other, SESSION))
        assertEquals(0, registrations.revokeSession(other, SESSION))
    }

    @Test
    fun mentionIntakeAppliesTheSamePolicyAsForegroundAlerts() = database { db ->
        register(db, INSTALLATION, "token")
        assertEquals(1, mention(db, 1), "default mode all, unmuted, enabled")
        assertEquals(0, mention(db, 1, newEvent = false), "replay inserts no fact and no notice")
        db.jdbc.update("DELETE FROM push_deliveries")
        assertEquals(
            0,
            mention(db, 1, newEvent = false),
            "completed notice is not resent on replay",
        )
        preference(db, "server", SERVER, "none")
        assertEquals(0, mention(db, 2))
        preference(db, "channel", CHANNEL, "mentions")
        assertEquals(1, mention(db, 3), "channel override precedes server none")
        db.jdbc.update(
            "INSERT INTO notification_mutes VALUES (?, ?, 'server', ?)",
            MEMBERSHIP,
            SERVER,
            SERVER,
        )
        assertEquals(0, mention(db, 4), "hard server mute dominates")
        db.jdbc.update("DELETE FROM notification_mutes")
        db.transaction {
            PostgresChannelReadStore(db.namedJdbc).advance(USER, SERVER, MEMBERSHIP, CHANNEL, 6)
        }
        assertEquals(0, mention(db, 5), "already read through the mention")
        assertEquals(0, mention(db, 7, occurred = Instant.now().minus(Duration.ofMinutes(11))))
        PostgresPushRegistrationStore(db.namedJdbc).setEnabled(USER, false)
        assertEquals(0, mention(db, 8))
        assertEquals(0, pending(db), "switching off removes queued notices")
        PostgresPushRegistrationStore(db.namedJdbc).setEnabled(USER, true)
        assertEquals(0, mention(db, 9, push = false), "feature flag off records nothing")
        assertEquals(1, mention(db, 10))
    }

    @Test
    fun claimsLeaseRecheckPolicyAndRecordOutcomes() = database { db ->
        register(db, INSTALLATION, "token")
        val store = deliveries(db)
        assertEquals(PushClaim.Empty, store.claimNext(Duration.ofSeconds(30)))
        recordDirectMessage(db)
        val claim = assertIs<PushClaim.Ready>(store.claimNext(Duration.ofSeconds(30)))
        assertEquals(1, claim.attempt)
        assertEquals(PushKind.DIRECT_MESSAGE, claim.notice.kind)
        assertEquals("token", claim.notice.token)
        assertEquals(PushClaim.Empty, store.claimNext(Duration.ofSeconds(30)), "leased")
        store.retry(claim.notice, claim.attempt, Duration.ZERO)
        val second = assertIs<PushClaim.Ready>(store.claimNext(Duration.ofSeconds(30)))
        assertEquals(2, second.attempt)
        store.complete(claim.notice, claim.attempt) // Stale attempt cannot erase the newer lease.
        assertEquals(1, pending(db))
        store.complete(second.notice, second.attempt)
        assertEquals(0, pending(db))

        assertEquals(1, mention(db, 1))
        db.jdbc.update(
            "INSERT INTO notification_mutes VALUES (?, ?, 'channel', ?)",
            MEMBERSHIP,
            SERVER,
            CHANNEL,
        )
        assertEquals(
            PushClaim.Discarded,
            store.claimNext(Duration.ofSeconds(30)),
            "muted after intake",
        )
        assertEquals(0, pending(db))
        db.jdbc.update("DELETE FROM notification_mutes")

        recordDirectMessage(db)
        db.jdbc.update("UPDATE push_deliveries SET occurred_at = now() - interval '11 minutes'")
        assertEquals(PushClaim.Discarded, store.claimNext(Duration.ofSeconds(30)), "stale")

        recordDirectMessage(db)
        val rejected = assertIs<PushClaim.Ready>(store.claimNext(Duration.ofSeconds(30)))
        register(db, INSTALLATION, "refreshed")
        store.removeDevice(rejected.notice)
        assertEquals(listOf("refreshed"), tokens(db, USER), "a refreshed token survives")
        store.removeDevice(rejected.notice.copy(token = "refreshed"))
        assertEquals(0, count(db, "push_devices"))
        assertEquals(0, pending(db))
    }

    @Test
    fun aRingingCallIsReplacedInPlaceWhenRingingEnds() = database { db ->
        register(db, INSTALLATION, "token")
        val store = deliveries(db)
        val call = UUID.randomUUID()
        assertEquals(1, ringing(db, call))
        assertEquals(0, ringing(db, call), "a redelivered ringing event queues nothing")
        val ring = assertIs<PushClaim.Ready>(store.claimNext(Duration.ofSeconds(30)))
        assertEquals(PushKind.CALL, ring.notice.kind)
        assertEquals(call, ring.notice.messageId)
        assertEquals(CALLER, ring.notice.authorId)
        assertNull(ring.notice.callOutcome)

        assertEquals(1, ringEnded(db, call, "answered"), "the leased ring row is replaced")
        assertEquals(1, pending(db))
        store.complete(ring.notice, ring.attempt) // The in-flight ring cannot erase its successor.
        store.retry(ring.notice, ring.attempt, Duration.ofMinutes(5))
        val ended = assertIs<PushClaim.Ready>(store.claimNext(Duration.ofSeconds(30)))
        assertEquals(PushKind.CALL_ENDED, ended.notice.kind)
        assertEquals(PrivateCallRingOutcome.ANSWERED, ended.notice.callOutcome)
        assertEquals(1, ended.attempt, "a replacing notice starts its own attempts")
        assertEquals(0, ringEnded(db, call, "answered"), "replay leaves the ended row alone")
        assertEquals(
            1,
            db.jdbc.queryForObject("SELECT attempt_count FROM push_deliveries", Int::class.java),
        )
        assertEquals(0, ringing(db, call), "an ended call is never turned back into a ring")
        store.complete(ended.notice, ended.attempt)
        assertEquals(0, pending(db))

        val unseen = UUID.randomUUID()
        assertEquals(1, ringEnded(db, unseen, "no_answer"), "ended may arrive without a ring")
        val missed = assertIs<PushClaim.Ready>(store.claimNext(Duration.ofSeconds(30)))
        assertEquals(PrivateCallRingOutcome.NO_ANSWER, missed.notice.callOutcome)
    }

    @Test
    fun aRingingNoticeIsNeverQueuedOrSentAfterItsDeadline() = database { db ->
        register(db, INSTALLATION, "token")
        val store = deliveries(db)
        val now = Instant.now()
        assertEquals(0, ringing(db, started = now.minusSeconds(31)), "deadline already passed")
        assertEquals(1, ringing(db))
        db.jdbc.update("UPDATE push_deliveries SET expires_at = now() - interval '1 second'")
        assertEquals(PushClaim.Discarded, store.claimNext(Duration.ofSeconds(30)), "expired")
        assertEquals(0, pending(db))

        assertEquals(0, ringing(db, push = false), "feature flag off records nothing")
        assertEquals(0, ringEnded(db, UUID.randomUUID(), "cancelled", push = false))
        PostgresPushRegistrationStore(db.namedJdbc).setEnabled(USER, false)
        assertEquals(0, ringing(db), "account switch off")
        assertEquals(0, ringEnded(db, UUID.randomUUID(), "cancelled"))
        PostgresPushRegistrationStore(db.namedJdbc).setEnabled(USER, true)
        assertEquals(1, ringing(db))
        PostgresPushRegistrationStore(db.namedJdbc).setEnabled(USER, false)
        assertEquals(0, pending(db), "switching off removes a queued ring")
        assertEquals(0, ringing(db, callee = UUID.randomUUID()), "no device for another user")
    }

    @Test
    fun readinessRequiresTheCallPushMigration() = database { db ->
        val health = SchemaHealthIndicator(db.dataSource, DatabaseProperties())
        assertEquals(Status.UP, health.health().status)
        db.jdbc.update("UPDATE flyway_schema_history SET success = false WHERE version = '9'")
        assertEquals(Status.DOWN, health.health().status)
    }

    @Test
    fun deletionCleanupAndDepartureNeverLeavePendingMentionNotices() = database { db ->
        register(db, INSTALLATION, "token")
        assertEquals(1, mention(db, 1))
        db.jdbc.update("UPDATE membership_read_scopes SET is_active = false, removed_at = now()")
        assertEquals(PushClaim.Discarded, deliveries(db).claimNext(Duration.ofSeconds(30)))
        db.jdbc.update("UPDATE membership_read_scopes SET is_active = true, removed_at = NULL")
        assertEquals(1, mention(db, 2))
        val channels = PostgresChannelDeletionStore(db.namedJdbc)
        db.transaction { channels.recordFence(UUID.randomUUID(), SERVER, CHANNEL, Instant.now()) }
        db.transaction { channels.cleanDeletedChannel(CHANNEL) }
        assertEquals(0, pending(db))

        val otherChannel = UUID.randomUUID()
        db.seedActivity(otherChannel)
        assertEquals(1, mention(db, 3, channel = otherChannel))
        val servers = PostgresServerDeletionStore(db.namedJdbc)
        db.transaction { servers.recordFence(serverDeleted()) }
        db.transaction { servers.cleanDeletedServer(SERVER) }
        assertEquals(0, pending(db))
    }

    @Test
    fun grantsAndReadinessRequireTheCompleteV8Schema() = database { db ->
        listOf("push_settings", "push_devices", "push_deliveries").forEach { table ->
            assertEquals(
                false,
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime', '$table', 'TRUNCATE')",
                    Boolean::class.java,
                ),
            )
        }
        assertEquals(
            false,
            db.jdbc.queryForObject(
                "SELECT has_table_privilege('unread_runtime', 'push_settings', 'DELETE')",
                Boolean::class.java,
            ),
        )
        val health = SchemaHealthIndicator(db.dataSource, DatabaseProperties())
        assertEquals(Status.UP, health.health().status)
        db.jdbc.execute("DROP INDEX ix_push_devices_session")
        assertEquals(Status.DOWN, health.health().status)
    }

    private fun database(test: (UnreadPublicationDatabase) -> Unit) {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity(sequence = 100)
            test(db)
        }
    }

    private fun deliveries(db: UnreadPublicationDatabase, push: Boolean = true) =
        PostgresPushDeliveryStore(db.namedJdbc, PushProperties(enabled = push))

    private fun register(
        db: UnreadPublicationDatabase,
        installation: UUID,
        token: String,
        user: UUID = USER,
    ) =
        PostgresPushRegistrationStore(db.namedJdbc)
            .register(PushRegistration(user, SESSION, installation, PushPlatform.ANDROID, token))

    private fun recordDirectMessage(db: UnreadPublicationDatabase) = db.transaction {
        deliveries(db)
            .recordDirectMessage(
                DirectMessageCreatedPayload(
                    UUID.randomUUID(),
                    UUID.randomUUID(),
                    UUID.randomUUID(),
                    USER,
                    1,
                    Instant.now(),
                )
            )
    }

    /** Records a ringing fact and returns how many rows it inserted. */
    private fun ringing(
        db: UnreadPublicationDatabase,
        call: UUID = UUID.randomUUID(),
        started: Instant = Instant.now(),
        push: Boolean = true,
        callee: UUID = USER,
    ): Int = db.transaction {
        deliveries(db, push)
            .recordCallRinging(
                PrivateCallRingingPayload(
                    call,
                    CONVERSATION,
                    CALLER,
                    callee,
                    started,
                    started.plusSeconds(30),
                )
            )
    }

    /** Records a ring-ended fact and returns how many rows it inserted or replaced. */
    private fun ringEnded(
        db: UnreadPublicationDatabase,
        call: UUID,
        outcome: String,
        push: Boolean = true,
    ): Int = db.transaction {
        deliveries(db, push)
            .recordCallRingEnded(
                PrivateCallRingEndedPayload(
                    call,
                    CONVERSATION,
                    CALLER,
                    USER,
                    outcome,
                    Instant.now(),
                )
            )
    }

    /** Records one mention fact through the real intake and returns the notices it queued. */
    private fun mention(
        db: UnreadPublicationDatabase,
        sequence: Long,
        occurred: Instant = Instant.now(),
        newEvent: Boolean = true,
        push: Boolean = true,
        channel: UUID = CHANNEL,
    ): Int {
        val before = pending(db)
        val event =
            EventEnvelope(
                if (newEvent) UUID.randomUUID() else lastEvent,
                EventTypes.MESSAGE_MENTIONS_CREATED,
                occurred,
                MessageMentionsCreatedPayload(
                    SERVER,
                    channel,
                    if (newEvent) UUID.randomUUID() else lastMessage,
                    sequence,
                    listOf(MentionRecipient(USER, MEMBERSHIP)),
                ),
            )
        if (newEvent) {
            lastEvent = event.id
            lastMessage = event.payload.messageId
            lastOccurred = occurred
        }
        val replay = if (newEvent) event else event.copy(occurredAt = lastOccurred)
        db.transaction {
            PostgresMessageMentionsStore(
                    db.namedJdbc,
                    PostgresUnreadPublicationStore(db.namedJdbc),
                    deliveries(db, push),
                )
                .record(replay)
        }
        return pending(db) - before
    }

    private fun preference(db: UnreadPublicationDatabase, scope: String, id: UUID, mode: String) {
        db.jdbc.update(
            "INSERT INTO notification_preferences VALUES (?, ?, ?, ?, ?)",
            MEMBERSHIP,
            SERVER,
            scope,
            id,
            mode,
        )
    }

    private fun tokens(db: UnreadPublicationDatabase, user: UUID): List<String> =
        db.jdbc
            .queryForList(
                "SELECT token FROM push_devices WHERE user_id = ? ORDER BY token",
                String::class.java,
                user,
            )
            .filterNotNull()

    private fun pending(db: UnreadPublicationDatabase) = count(db, "push_deliveries")

    private fun count(db: UnreadPublicationDatabase, table: String) =
        db.jdbc.queryForObject("SELECT count(*) FROM $table", Int::class.java)!!

    private fun serverDeleted() =
        EventEnvelope(
            UUID.randomUUID(),
            EventTypes.SERVER_DELETED,
            Instant.now(),
            ServerDeletedPayload(SERVER, 3, UUID.randomUUID(), Instant.now()),
        )

    private var lastEvent: UUID = UUID.randomUUID()
    private var lastMessage: UUID = UUID.randomUUID()
    private var lastOccurred: Instant = Instant.now()

    private companion object {
        val INSTALLATION: UUID = UUID.fromString("78000000-0000-4000-8000-0000000000a1")
        val SESSION: UUID = UUID.fromString("78000000-0000-4000-8000-0000000000a2")
        val CONVERSATION: UUID = UUID.fromString("39600000-0000-4000-8000-0000000000a3")
        val CALLER: UUID = UUID.fromString("39600000-0000-4000-8000-0000000000a4")
    }
}
