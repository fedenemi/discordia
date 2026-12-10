package org.discordia.notifications

import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.health.SchemaHealthIndicator
import org.discordia.notifications.persistence.*
import org.junit.jupiter.api.Test
import org.springframework.boot.health.contributor.Status

/** Preference persistence uses real PostgreSQL and the existing membership/outbox fences. */
class NotificationPreferenceIntegrationTests {
    private fun store(db: UnreadPublicationDatabase) =
        PostgresNotificationMuteStore(db.namedJdbc, PostgresUnreadPublicationStore(db.namedJdbc))

    private fun access() =
        ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, listOf(CHANNEL))

    @Test
    fun persistsOverridesResetsInheritanceAndPreservesUnreadAndMutes() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            db.jdbc.update(
                "INSERT INTO channel_mentions VALUES (?,?,?,7)",
                MEMBERSHIP,
                SERVER,
                CHANNEL,
            )
            val store = store(db)
            fun set(channel: UUID?, mode: String?) = db.transaction {
                store.setPreference(USER, access(), channel, mode)
            }
            fun read() = db.transaction { store.read(USER, access()) }
            assertEquals("all", read().serverPreference)
            assertTrue(read().channelPreferences.isEmpty())
            set(null, "none")
            set(CHANNEL, "all")
            assertEquals("none", read().serverPreference)
            assertEquals(mapOf(CHANNEL.toString() to "all"), read().channelPreferences)
            val revision =
                db.jdbc.queryForObject(
                    "SELECT scope_revision FROM unread_publication_outbox WHERE change='membership'",
                    Long::class.java,
                )
            set(CHANNEL, "all")
            assertEquals(
                revision,
                db.jdbc.queryForObject(
                    "SELECT scope_revision FROM unread_publication_outbox WHERE change='membership'",
                    Long::class.java,
                ),
            )
            set(CHANNEL, "mentions")
            db.transaction { store.set(USER, access(), null, true) }
            assertTrue(read().serverMuted)
            assertEquals("mentions", read().channelPreferences[CHANNEL.toString()])
            assertEquals(
                listOf(CHANNEL),
                db.transaction {
                        PostgresServerUnreadStore(db.namedJdbc)
                            .findUnread(USER, SERVER, MEMBERSHIP, listOf(CHANNEL))
                    }
                    .unreadChannelIds,
            )
            assertEquals(
                7L,
                db.jdbc.queryForObject(
                    "SELECT mention_sequence FROM channel_mentions",
                    Long::class.java,
                ),
            )
            set(CHANNEL, null)
            set(null, null)
            assertEquals("all", read().serverPreference)
            assertTrue(read().channelPreferences.isEmpty())
            assertTrue(read().serverMuted)
            set(CHANNEL, "none")
            assertEquals(
                "none",
                db.transaction { store(db).read(USER, access()) }
                    .channelPreferences[CHANNEL.toString()],
            )
            db.jdbc.update("DELETE FROM membership_read_scopes WHERE membership_id=?", MEMBERSHIP)
            assertEquals(
                0,
                db.jdbc.queryForObject(
                    "SELECT count(*) FROM notification_preferences",
                    Int::class.java,
                ),
            )
            assertFailsWith<ProjectionSynchronizationException> { set(CHANNEL, "all") }
        }
    }

    @Test
    fun rejectsDeniedForeignDeletedAndOldMembershipTargets() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            val store = store(db)
            val service = NotificationMutes(ServerUnreadVisibilityPort { access() }, store)
            assertFailsWith<ServerUnreadAccessDeniedException> {
                service.setPreference(USER, SERVER, UUID.randomUUID(), "all")
            }
            val denied =
                NotificationMutes(
                    ServerUnreadVisibilityPort { ServerUnreadVisibilityDecision.Denied },
                    store,
                )
            assertFailsWith<ServerUnreadAccessDeniedException> {
                denied.setPreference(USER, SERVER, null, "all")
            }
            assertFailsWith<ProjectionSynchronizationException> {
                db.transaction {
                    store.setPreference(
                        USER,
                        access().copy(membershipId = UUID.randomUUID()),
                        null,
                        "none",
                    )
                }
            }
            db.jdbc.update(
                "UPDATE channel_activity SET is_deleted=true, deleted_at=now(), deletion_event_id=?",
                UUID.randomUUID(),
            )
            assertFailsWith<ChannelNotFoundException> {
                db.transaction { store.setPreference(USER, access(), CHANNEL, "all") }
            }
        }
    }

    @Test
    fun publicationFailureRollsBackPreference() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            val publications = PostgresUnreadPublicationStore(db.namedJdbc)
            val failing =
                object : UnreadPublicationStore by publications {
                    override fun record(scope: UnreadPublicationScope): PendingUnreadPublication {
                        publications.record(scope)
                        throw UnreadPublicationCapacityException("forced failure")
                    }
                }
            val store = PostgresNotificationMuteStore(db.namedJdbc, failing)
            assertFailsWith<UnreadPublicationCapacityException> {
                db.transaction { store.setPreference(USER, access(), CHANNEL, "mentions") }
            }
            assertEquals(
                0,
                db.jdbc.queryForObject(
                    "SELECT count(*) FROM notification_preferences",
                    Int::class.java,
                ),
            )
            assertEquals(0L, db.pendingCount())
        }
    }

    @Test
    fun v6MigrationPreservesExistingDataAndReadinessChecksSchemaAndGrants() {
        UnreadPublicationDatabase().use { db ->
            db.start("5")
            db.seedMembership()
            db.seedActivity()
            db.jdbc.update(
                "INSERT INTO notification_mutes VALUES (?,?,'server',?)",
                MEMBERSHIP,
                SERVER,
                SERVER,
            )
            assertEquals(
                Status.DOWN,
                SchemaHealthIndicator(db.dataSource, DatabaseProperties()).health().status,
            )
            assertEquals(4, db.migrate())
            assertEquals(
                Status.UP,
                SchemaHealthIndicator(db.dataSource, DatabaseProperties()).health().status,
            )
            assertTrue(db.transaction { store(db).read(USER, access()) }.serverMuted)
            assertEquals(
                "7",
                db.transaction { store(db).read(USER, access()) }
                    .channelSequences[CHANNEL.toString()],
            )
            assertTrue(
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime','notification_preferences','SELECT,INSERT,UPDATE,DELETE')",
                    Boolean::class.java,
                )!!
            )
            assertFalse(
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime','notification_preferences','TRUNCATE')",
                    Boolean::class.java,
                )!!
            )
            db.jdbc.execute(
                "ALTER INDEX ix_notification_preferences_server RENAME TO temporarily_missing_server_index"
            )
            assertEquals(
                Status.DOWN,
                SchemaHealthIndicator(db.dataSource, DatabaseProperties()).health().status,
            )
            db.jdbc.execute(
                "ALTER INDEX temporarily_missing_server_index RENAME TO ix_notification_preferences_server"
            )
            assertEquals(
                Status.UP,
                SchemaHealthIndicator(db.dataSource, DatabaseProperties()).health().status,
            )
            db.jdbc.execute("DROP INDEX ix_notification_preferences_channel")
            assertEquals(
                Status.DOWN,
                SchemaHealthIndicator(db.dataSource, DatabaseProperties()).health().status,
            )
        }
    }

    @Test
    fun channelCleanupDeletesBoundedOverridesBeforeAcknowledging() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            val store = store(db)
            db.transaction { store.setPreference(USER, access(), CHANNEL, "mentions") }
            // Include more than one cleanup batch, with independent membership owners.
            db.jdbc.update(
                """INSERT INTO membership_read_scopes(membership_id,server_id,user_id,access_version,changed_at)
                SELECT ('15000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid, ?,
                    ('14000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid, 1, now()
                FROM generate_series(1,100) AS i""",
                SERVER,
            )
            db.jdbc.update(
                """INSERT INTO notification_preferences(membership_id,server_id,scope_type,scope_id,mode)
                SELECT membership_id,server_id,'channel',?,'none' FROM membership_read_scopes WHERE membership_id<>?""",
                CHANNEL,
                MEMBERSHIP,
            )
            val deletion = PostgresChannelDeletionStore(db.namedJdbc)
            db.transaction {
                deletion.recordFence(UUID.randomUUID(), SERVER, CHANNEL, java.time.Instant.now())
            }
            db.transaction { deletion.cleanDeletedChannel(CHANNEL) }
            assertEquals(
                1,
                db.jdbc.queryForObject(
                    "SELECT count(*) FROM notification_preferences",
                    Int::class.java,
                ),
            )
            assertEquals(
                0,
                db.jdbc.queryForObject(
                    "SELECT count(*) FROM channel_deletion_acks",
                    Int::class.java,
                ),
            )
            db.transaction { deletion.cleanDeletedChannel(CHANNEL) }
            assertEquals(
                0,
                db.jdbc.queryForObject(
                    "SELECT count(*) FROM notification_preferences",
                    Int::class.java,
                ),
            )
            assertEquals(
                1,
                db.jdbc.queryForObject(
                    "SELECT count(*) FROM channel_deletion_acks",
                    Int::class.java,
                ),
            )
            assertFailsWith<ChannelNotFoundException> {
                db.transaction { store.setPreference(USER, access(), CHANNEL, "all") }
            }
        }
    }

    @Test
    fun concurrentWritesAreSerializedAndHiddenChannelsStayPrivate() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            val store = store(db)
            val executor = java.util.concurrent.Executors.newFixedThreadPool(2)
            try {
                val futures =
                    listOf("all", "mentions").map { mode ->
                        executor.submit {
                            db.transaction { store.setPreference(USER, access(), CHANNEL, mode) }
                        }
                    }
                futures.forEach { it.get(10, java.util.concurrent.TimeUnit.SECONDS) }
            } finally {
                executor.shutdownNow()
            }
            assertEquals(
                1,
                db.jdbc.queryForObject(
                    "SELECT count(*) FROM notification_preferences",
                    Int::class.java,
                ),
            )
            val hidden = access().copy(textChannelIds = emptyList())
            assertTrue(db.transaction { store.read(USER, hidden) }.channelPreferences.isEmpty())
        }
    }

    @Test
    fun departingMembershipCannotTransferPreferencesToARejoin() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            val store = store(db)
            db.transaction { store.setPreference(USER, access(), null, "none") }
            val membershipStore = PostgresMembershipStore(db.namedJdbc)
            db.transaction {
                membershipStore.apply(SERVER, USER, MEMBERSHIP, false, 2, java.time.Instant.now())
            }
            assertEquals(
                0,
                db.jdbc.queryForObject(
                    "SELECT count(*) FROM notification_preferences",
                    Int::class.java,
                ),
            )
            val newId = UUID.randomUUID()
            db.transaction {
                membershipStore.apply(SERVER, USER, newId, true, 3, java.time.Instant.now())
            }
            assertFailsWith<ProjectionSynchronizationException> {
                db.transaction { store.setPreference(USER, access(), null, "all") }
            }
            assertEquals(
                "all",
                db.transaction { store.read(USER, access().copy(membershipId = newId)) }
                    .serverPreference,
            )
        }
    }
}
