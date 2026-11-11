package org.discordia.notifications

import java.time.Instant
import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.contract.*
import org.discordia.notifications.health.SchemaHealthIndicator
import org.discordia.notifications.persistence.*
import org.junit.jupiter.api.Test
import org.springframework.boot.health.contributor.Status

/** History must survive read progress without transferring an old membership's private facts. */
class NotificationHistoryIntegrationTests {
    private fun event(sequence: Long, at: Instant = Instant.now().minusSeconds(60)) =
        EventEnvelope(
            UUID.randomUUID(),
            EventTypes.MESSAGE_MENTIONS_CREATED,
            at,
            MessageMentionsCreatedPayload(
                SERVER,
                CHANNEL,
                UUID.randomUUID(),
                sequence,
                listOf(MentionRecipient(USER, MEMBERSHIP)),
            ),
        )

    private fun database(test: (UnreadPublicationDatabase) -> Unit) {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            test(db)
        }
    }

    @Test
    fun recordsEachCreationOnceIncludingReadAndLowerHighWaters() = database { db ->
        val intake =
            PostgresMessageMentionsStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
                NO_PUSH,
            )
        val history = PostgresNotificationHistoryStore(db.namedJdbc)
        val newest = event(7)
        db.transaction { intake.record(newest) }
        db.transaction {
            PostgresChannelReadStore(db.namedJdbc).advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
        }
        val older = event(4, newest.occurredAt.minusSeconds(1))
        assertEquals(0, db.transaction { intake.record(older) })
        assertEquals(0, db.transaction { intake.record(newest) })
        val page = history.candidates(USER, 1, null)
        assertEquals(listOf(newest.payload.messageId), page.items.map { it.item.id })
        assertEquals(newest.payload.messageId, page.nextCursor)
        val next = history.candidates(USER, 1, page.nextCursor)
        assertEquals(listOf(older.payload.messageId), next.items.map { it.item.id })
        assertNull(next.nextCursor)
        assertTrue(
            PostgresServerUnreadStore(db.namedJdbc)
                .findUnread(USER, SERVER, MEMBERSHIP, listOf(CHANNEL), true)
                .mentionSequences
                .isEmpty()
        )
        assertFailsWith<NotificationHistoryCursorException> {
            history.candidates(UUID.randomUUID(), 1, page.nextCursor)
        }
        assertFailsWith<MentionIdentityConflictException> {
            db.transaction {
                intake.record(newest.copy(payload = newest.payload.copy(sequence = 6)))
            }
        }
        assertEquals(2, history.candidates(USER, 50, null).items.size)
    }

    @Test
    fun oldFactsExpireAndDepartedScopesAreImmediatelyInvisible() = database { db ->
        val intake =
            PostgresMessageMentionsStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
                NO_PUSH,
            )
        val history = PostgresNotificationHistoryStore(db.namedJdbc)
        val current = event(7)
        db.transaction { intake.record(event(4, Instant.now().minusSeconds(31L * 86400))) }
        db.transaction { intake.record(current) }
        assertEquals(1, history.candidates(USER, 25, null).items.size)
        val loaded = history.candidates(USER, 25, null).items
        db.transaction {
            PostgresMembershipStore(db.namedJdbc)
                .apply(SERVER, USER, MEMBERSHIP, false, 2, Instant.now())
        }
        assertTrue(history.visible(USER, loaded).isEmpty())
        val replacement = UUID.randomUUID()
        db.transaction {
            PostgresMembershipStore(db.namedJdbc)
                .apply(SERVER, USER, replacement, true, 3, Instant.now())
        }
        assertTrue(history.visible(USER, history.candidates(USER, 25, null).items).isEmpty())
        assertEquals(0, db.transaction { intake.record(current) })
        db.jdbc.update("UPDATE notification_history SET expires_at=now()-interval '1 second'")
        assertEquals(1, history.purgeExpired())
        assertEquals(0, history.purgeExpired())
    }

    @Test
    fun v7UpgradePreservesPreferencesAndRequiresAllHistoryIndexes() {
        UnreadPublicationDatabase().use { db ->
            db.start("6")
            db.seedMembership()
            db.seedActivity()
            db.jdbc.update(
                "INSERT INTO notification_preferences VALUES (?,?,'server',?,'mentions')",
                MEMBERSHIP,
                SERVER,
                SERVER,
            )
            val health = SchemaHealthIndicator(db.dataSource, DatabaseProperties())
            assertEquals(Status.DOWN, health.health().status)
            assertEquals(2, db.migrate())
            assertEquals(Status.UP, health.health().status)
            assertEquals(
                "mentions",
                db.jdbc.queryForObject(
                    "SELECT mode FROM notification_preferences",
                    String::class.java,
                ),
            )
            assertTrue(
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime','notification_history','SELECT,INSERT,UPDATE,DELETE')",
                    Boolean::class.java,
                )!!
            )
            assertFalse(
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime','notification_history','TRUNCATE')",
                    Boolean::class.java,
                )!!
            )
            for (index in
                listOf(
                    "ix_notification_history_user",
                    "ix_notification_history_channel",
                    "ix_notification_history_expiry",
                )) {
                db.jdbc.execute("ALTER INDEX $index RENAME TO history_index_temporarily_missing")
                assertEquals(Status.DOWN, health.health().status, index)
                db.jdbc.execute("ALTER INDEX history_index_temporarily_missing RENAME TO $index")
                assertEquals(Status.UP, health.health().status)
            }
        }
    }

    @Test
    fun channelCleanupAndExpiryRemainBoundedBeforeAcknowledgement() = database { db ->
        val intake =
            PostgresMessageMentionsStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
                NO_PUSH,
            )
        val history = PostgresNotificationHistoryStore(db.namedJdbc)
        db.jdbc.update("UPDATE channel_activity SET latest_message_sequence=200")
        (1L..101L).forEach { sequence -> db.transaction { intake.record(event(sequence)) } }
        val deletion = PostgresChannelDeletionStore(db.namedJdbc)
        db.transaction { deletion.recordFence(UUID.randomUUID(), SERVER, CHANNEL, Instant.now()) }
        assertTrue(history.visible(USER, history.candidates(USER, 25, null).items).isEmpty())
        db.transaction { deletion.cleanDeletedChannel(CHANNEL) }
        assertEquals(
            1,
            db.jdbc.queryForObject("SELECT count(*) FROM notification_history", Int::class.java),
        )
        assertEquals(
            0,
            db.jdbc.queryForObject("SELECT count(*) FROM channel_deletion_acks", Int::class.java),
        )
        db.transaction { deletion.cleanDeletedChannel(CHANNEL) }
        assertEquals(
            0,
            db.jdbc.queryForObject("SELECT count(*) FROM notification_history", Int::class.java),
        )
        assertEquals(
            1,
            db.jdbc.queryForObject("SELECT count(*) FROM channel_deletion_acks", Int::class.java),
        )
    }

    @Test
    fun expiryAndServerPurgeDeleteOnlyBoundedBatches() = database { db ->
        val intake =
            PostgresMessageMentionsStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
                NO_PUSH,
            )
        val history = PostgresNotificationHistoryStore(db.namedJdbc)
        db.jdbc.update("UPDATE channel_activity SET latest_message_sequence=200")
        (1L..101L).forEach { sequence -> db.transaction { intake.record(event(sequence)) } }
        db.jdbc.update("UPDATE notification_history SET expires_at=now()-interval '1 second'")
        assertEquals(100, history.purgeExpired())
        assertEquals(1, history.purgeExpired())
        assertEquals(0, history.purgeExpired())
        (1L..101L).forEach { sequence -> db.transaction { intake.record(event(sequence)) } }
        val deletion = PostgresServerDeletionStore(db.namedJdbc)
        val time = Instant.now()
        db.transaction {
            deletion.recordFence(
                EventEnvelope(
                    UUID.randomUUID(),
                    EventTypes.SERVER_DELETED,
                    time,
                    ServerDeletedPayload(SERVER, 2, USER, time),
                )
            )
        }
        db.transaction { deletion.cleanDeletedServer(SERVER) }
        assertEquals(
            1,
            db.jdbc.queryForObject("SELECT count(*) FROM notification_history", Int::class.java),
        )
        assertTrue(db.transaction { deletion.findPendingAcknowledgements(10) }.isEmpty())
        repeat(10) { db.transaction { deletion.cleanDeletedServer(SERVER) } }
        assertEquals(
            0,
            db.jdbc.queryForObject("SELECT count(*) FROM notification_history", Int::class.java),
        )
        assertEquals(1, db.transaction { deletion.findPendingAcknowledgements(10) }.size)
    }

    @Test
    fun invalidationFailureRollsBackHistoryWithTheMentionProjection() = database { db ->
        val publications = PostgresUnreadPublicationStore(db.namedJdbc)
        val failing =
            object : UnreadPublicationStore by publications {
                override fun record(scope: UnreadPublicationScope): PendingUnreadPublication {
                    publications.record(scope)
                    throw UnreadPublicationCapacityException("forced rollback")
                }
            }
        assertFailsWith<UnreadPublicationCapacityException> {
            db.transaction {
                PostgresMessageMentionsStore(db.namedJdbc, failing, NO_PUSH).record(event(7))
            }
        }
        assertEquals(
            0,
            db.jdbc.queryForObject("SELECT count(*) FROM notification_history", Int::class.java),
        )
        assertEquals(
            0,
            db.jdbc.queryForObject("SELECT count(*) FROM channel_mentions", Int::class.java),
        )
        assertEquals(0L, db.pendingCount())
    }

    @Test
    fun retiredHistoryKeepsBoundedCursorProgressWithoutRemoteAuthorityOrDataExposure() =
        database { db ->
            val intake =
                PostgresMessageMentionsStore(
                    db.namedJdbc,
                    PostgresUnreadPublicationStore(db.namedJdbc),
                    NO_PUSH,
                )
            db.jdbc.update("UPDATE channel_activity SET latest_message_sequence=200")
            (1L..101L).forEach { sequence -> db.transaction { intake.record(event(sequence)) } }
            db.transaction {
                PostgresMembershipStore(db.namedJdbc)
                    .apply(SERVER, USER, MEMBERSHIP, false, 2, Instant.now())
            }
            val store = PostgresNotificationHistoryStore(db.namedJdbc)
            val raw = store.candidates(USER, 25, null)
            assertEquals(25, raw.items.size)
            assertTrue(raw.items.none { it.locallyVisible })
            assertNotNull(raw.nextCursor)
            val service =
                GetNotificationHistory(
                    ServerUnreadVisibilityPort { error("retired raw rows must not call Servers") },
                    store,
                )
            val first = service.get(USER, 25, null)
            val next = service.get(USER, 25, first.nextCursor)
            assertTrue(first.items.isEmpty())
            assertTrue(next.items.isEmpty())
            assertNotEquals(first.nextCursor, next.nextCursor)
        }
}
