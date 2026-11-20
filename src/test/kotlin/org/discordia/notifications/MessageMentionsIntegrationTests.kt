package org.discordia.notifications

import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.contract.*
import org.discordia.notifications.health.SchemaHealthIndicator
import org.discordia.notifications.persistence.*
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.boot.health.contributor.Status

/** Real transactions prove ordering, rollback, membership isolation and bounded deletion. */
@Timeout(90)
class MessageMentionsIntegrationTests {
    @Test
    fun maximaDuplicatesReadsVisibilityAndMutingPreserveRecipientIsolation() = database { db ->
        val store =
            PostgresMessageMentionsStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
                NO_PUSH,
            )
        fun record(sequence: Long) = db.transaction { store.record(payload(sequence)) }
        assertEquals(1, record(5))
        assertEquals(0, record(5))
        assertEquals(0, record(4))
        assertEquals(mapOf(CHANNEL.toString() to "5"), snapshot(db).mentionSequences)
        assertEquals(listOf(CHANNEL), snapshot(db).unreadChannelIds)
        val anotherUser = UUID.randomUUID()
        val anotherMembership = UUID.randomUUID()
        db.seedMembership(anotherMembership, anotherUser)
        assertTrue(
            db.transaction {
                    PostgresServerUnreadStore(db.namedJdbc)
                        .findUnread(anotherUser, SERVER, anotherMembership, listOf(CHANNEL), true)
                }
                .mentionSequences
                .isEmpty()
        )
        assertTrue(
            db.transaction {
                    PostgresServerUnreadStore(db.namedJdbc)
                        .findUnread(USER, SERVER, MEMBERSHIP, emptyList(), true)
                }
                .mentionSequences
                .isEmpty()
        )
        val mutes =
            PostgresNotificationMuteStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
            )
        db.transaction {
            mutes.set(
                USER,
                ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, listOf(CHANNEL)),
                null,
                true,
            )
        }
        assertEquals("5", snapshot(db).mentionSequences[CHANNEL.toString()])
        val reads = PostgresChannelReadStore(db.namedJdbc)
        db.transaction { reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 4) }
        assertEquals("5", snapshot(db).mentionSequences[CHANNEL.toString()])
        db.transaction { reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 5) }
        assertTrue(snapshot(db).mentionSequences.isEmpty())
        assertEquals(0, record(5))
        assertEquals(1, record(7))
        db.transaction {
            PostgresMarkAllReadStore(db.namedJdbc)
                .advance(MarkAllReadBatch(USER, SERVER, MEMBERSHIP, listOf(CHANNEL)))
        }
        assertTrue(snapshot(db).mentionSequences.isEmpty())
        assertEquals(0, record(7))
    }

    @Test
    fun liveCueNamesOnlyUsersWhoseHistoryEntryThisDeliveryInserted() = database { db ->
        val announced = mutableListOf<List<UUID>>()
        val store =
            PostgresMessageMentionsStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
                NO_PUSH,
                HistoryLiveCues { users -> announced += users.toList() },
            )
        // History keeps only recent mentions, so the event must be inside the retention window.
        val event = payload(5).copy(occurredAt = java.time.Instant.now().minusSeconds(60))
        db.transaction { store.record(event) }
        // A redelivered event inserts no entry, so it announces nobody.
        db.transaction { store.record(event) }
        assertEquals(listOf(listOf(USER), emptyList()), announced)
    }

    @Test
    fun missingProjectionsRollBackTheWholeAudienceAndDeparturesDoNotTransferToRejoins() =
        database { db ->
            val store =
                PostgresMessageMentionsStore(
                    db.namedJdbc,
                    PostgresUnreadPublicationStore(db.namedJdbc),
                    NO_PUSH,
                )
            val other = MentionRecipient(UUID.randomUUID(), UUID.randomUUID())
            val event = payload(7, listOf(MentionRecipient(USER, MEMBERSHIP), other))
            assertFailsWith<MentionProjectionLagException> {
                db.transaction { store.record(event) }
            }
            assertEquals(0, count(db))
            assertEquals(0L, db.pendingCount())
            db.seedMembership(other.membershipId, other.userId)
            assertEquals(2, db.transaction { store.record(event) })
            val memberships = PostgresMembershipStore(db.namedJdbc)
            db.transaction {
                memberships.apply(SERVER, USER, MEMBERSHIP, false, 2, TIME.plusSeconds(1))
            }
            val rejoined = UUID.randomUUID()
            db.transaction {
                memberships.apply(SERVER, USER, rejoined, true, 3, TIME.plusSeconds(2))
            }
            assertEquals(0, db.transaction { store.record(payload()) })
            assertTrue(
                db.transaction {
                        PostgresServerUnreadStore(db.namedJdbc)
                            .findUnread(USER, SERVER, rejoined, listOf(CHANNEL), true)
                    }
                    .mentionSequences
                    .isEmpty()
            )
            assertEquals(1, count(db)) // Only the unrelated recipient remains.
            assertFailsWith<MentionIdentityConflictException> {
                db.transaction {
                    store.record(payload(7, listOf(MentionRecipient(other.userId, rejoined))))
                }
            }
        }

    @Test
    fun activityLagAndOutboxCapacityNeverCommitPartialState() = database { db ->
        val store =
            PostgresMessageMentionsStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
                NO_PUSH,
            )
        assertFailsWith<MentionProjectionLagException> {
            db.transaction { store.record(payload(8)) }
        }
        assertEquals(0, count(db))
        db.fillPending()
        assertFailsWith<UnreadPublicationCapacityException> {
            db.transaction { store.record(payload()) }
        }
        assertEquals(0, count(db))
        assertEquals(100_000L, db.pendingCount())
        db.clear()
        db.seedMembership()
        db.seedActivity()
        db.transaction { store.record(payload(5)) }
        db.fillPending(99_999)
        val other = MentionRecipient(UUID.randomUUID(), UUID.randomUUID())
        db.seedMembership(other.membershipId, other.userId)
        assertFailsWith<UnreadPublicationCapacityException> {
            db.transaction {
                store.record(payload(7, listOf(MentionRecipient(USER, MEMBERSHIP), other)))
            }
        }
        assertEquals(1, count(db))
        assertEquals("5", snapshot(db).mentionSequences[CHANNEL.toString()])
        assertEquals(
            1L,
            db.jdbc.queryForObject(
                "SELECT scope_revision FROM unread_publication_outbox WHERE change='membership'",
                Long::class.java,
            ),
        )
    }

    @Test
    fun concurrentReadAndMentionAlwaysFinishReadRegardlessOfCommitOrder() = database { db ->
        repeat(12) {
            db.clear()
            db.seedMembership()
            db.seedActivity()
            race(
                {
                    db.transaction {
                        PostgresMessageMentionsStore(
                                db.namedJdbc,
                                PostgresUnreadPublicationStore(db.namedJdbc),
                                NO_PUSH,
                            )
                            .record(payload())
                    }
                },
                {
                    db.transaction {
                        PostgresChannelReadStore(db.namedJdbc)
                            .advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
                    }
                },
            )
            assertTrue(snapshot(db).mentionSequences.isEmpty())
            assertEquals(
                0,
                db.transaction {
                    PostgresMessageMentionsStore(
                            db.namedJdbc,
                            PostgresUnreadPublicationStore(db.namedJdbc),
                            NO_PUSH,
                        )
                        .record(payload())
                },
            )
        }
    }

    @Test
    fun boundedChannelCleanupAcknowledgesOnlyAfterMentionsAndFencesLateEvents() = database { db ->
        val publications = PostgresUnreadPublicationStore(db.namedJdbc)
        val store = PostgresMessageMentionsStore(db.namedJdbc, publications, NO_PUSH)
        val recipients = (1..205).map { MentionRecipient(UUID.randomUUID(), UUID.randomUUID()) }
        recipients.forEach { db.seedMembership(it.membershipId, it.userId) }
        db.transaction { store.record(payload(7, recipients)) }
        val deletion = PostgresChannelDeletionStore(db.namedJdbc)
        db.transaction { deletion.recordFence(UUID.randomUUID(), SERVER, CHANNEL, TIME) }
        db.transaction { deletion.cleanDeletedChannel(CHANNEL) }
        assertEquals(105, count(db))
        assertTrue(db.transaction { deletion.findPendingAcknowledgements(10) }.isEmpty())
        repeat(5) { db.transaction { deletion.cleanDeletedChannel(CHANNEL) } }
        assertEquals(0, count(db))
        assertEquals(1, db.transaction { deletion.findPendingAcknowledgements(10) }.size)
        assertEquals(0, db.transaction { store.record(payload()) })
    }

    @Test
    fun concurrentServerFencePurgesMentionsBeforeReceiptAndCannotBeRepopulated() = database { db ->
        val store =
            PostgresMessageMentionsStore(
                db.namedJdbc,
                PostgresUnreadPublicationStore(db.namedJdbc),
                NO_PUSH,
            )
        val deletion = PostgresServerDeletionStore(db.namedJdbc)
        val event =
            EventEnvelope(
                UUID.randomUUID(),
                EventTypes.SERVER_DELETED,
                TIME,
                ServerDeletedPayload(SERVER, 2, USER, TIME),
            )
        race(
            { db.transaction { store.record(payload()) } },
            { db.transaction { deletion.recordFence(event) } },
        )
        repeat(8) { db.transaction { deletion.cleanDeletedServer(SERVER) } }
        assertEquals(0, count(db))
        assertEquals(1, db.transaction { deletion.findPendingAcknowledgements(10) }.size)
        assertEquals(0, db.transaction { store.record(payload()) })
    }

    @Test
    fun upgradePreservesV4RowsAndReadinessRequiresV5AndItsIndex() {
        UnreadPublicationDatabase().use { db ->
            db.start("4")
            db.seedMembership()
            db.seedActivity()
            assertEquals(
                Status.DOWN,
                SchemaHealthIndicator(db.dataSource, DatabaseProperties()).health().status,
            )
            assertEquals(5, db.migrate())
            assertEquals(
                Status.UP,
                SchemaHealthIndicator(db.dataSource, DatabaseProperties()).health().status,
            )
            assertTrue(
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime','channel_mentions','SELECT,INSERT,UPDATE,DELETE')",
                    Boolean::class.java,
                )!!
            )
            assertFalse(
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime','channel_mentions','TRUNCATE')",
                    Boolean::class.java,
                )!!
            )
            db.jdbc.execute("DROP INDEX ix_channel_mentions_cleanup")
            assertEquals(
                Status.DOWN,
                SchemaHealthIndicator(db.dataSource, DatabaseProperties()).health().status,
            )
        }
    }

    private fun database(test: (UnreadPublicationDatabase) -> Unit) {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            test(db)
        }
    }

    private fun snapshot(db: UnreadPublicationDatabase) = db.transaction {
        PostgresServerUnreadStore(db.namedJdbc)
            .findUnread(USER, SERVER, MEMBERSHIP, listOf(CHANNEL), true)
    }

    private fun payload(
        sequence: Long = 7,
        recipients: List<MentionRecipient> = listOf(MentionRecipient(USER, MEMBERSHIP)),
    ) =
        EventEnvelope(
            UUID.nameUUIDFromBytes("mention-$sequence-$recipients".toByteArray()),
            EventTypes.MESSAGE_MENTIONS_CREATED,
            TIME,
            MessageMentionsCreatedPayload(
                SERVER,
                CHANNEL,
                UUID.nameUUIDFromBytes("message-$sequence".toByteArray()),
                sequence,
                recipients,
            ),
        )

    private fun count(db: UnreadPublicationDatabase) =
        db.jdbc.queryForObject("SELECT count(*) FROM channel_mentions", Int::class.java)!!

    private fun race(first: () -> Any, second: () -> Any) {
        Executors.newVirtualThreadPerTaskExecutor().use { executor ->
            val start = CountDownLatch(1)
            val a = executor.submit {
                check(start.await(10, TimeUnit.SECONDS))
                first()
            }
            val b = executor.submit {
                check(start.await(10, TimeUnit.SECONDS))
                second()
            }
            start.countDown()
            a.get(20, TimeUnit.SECONDS)
            b.get(20, TimeUnit.SECONDS)
        }
    }
}
