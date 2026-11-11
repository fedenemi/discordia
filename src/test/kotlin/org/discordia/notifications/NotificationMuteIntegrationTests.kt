package org.discordia.notifications

import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.application.*
import org.discordia.notifications.config.DatabaseProperties
import org.discordia.notifications.health.SchemaHealthIndicator
import org.discordia.notifications.persistence.PostgresNotificationMuteStore
import org.discordia.notifications.persistence.PostgresServerUnreadStore
import org.discordia.notifications.persistence.PostgresUnreadPublicationStore
import org.junit.jupiter.api.Test
import org.springframework.boot.health.contributor.Status

/**
 * Real storage proves muting leaves unread truth intact, survives reload, and retires with access.
 */
class NotificationMuteIntegrationTests {
    @Test
    fun persistsIndependentChannelAndServerMutesWithoutChangingUnread() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            val access =
                ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, listOf(CHANNEL))
            val store =
                PostgresNotificationMuteStore(
                    db.namedJdbc,
                    PostgresUnreadPublicationStore(db.namedJdbc),
                )
            fun read() = db.transaction { store.read(USER, access) }
            fun set(channel: UUID?, muted: Boolean) = db.transaction {
                store.set(USER, access, channel, muted)
            }
            assertFalse(read().serverMuted)
            set(CHANNEL, true)
            set(CHANNEL, true)
            assertEquals(
                1L,
                db.jdbc.queryForObject(
                    "SELECT scope_revision FROM unread_publication_outbox WHERE change='membership'",
                    Long::class.java,
                ),
            )
            assertEquals(listOf(CHANNEL), read().mutedChannelIds)
            set(null, true)
            set(CHANNEL, false)
            assertTrue(read().serverMuted)
            assertEquals(emptyList(), read().mutedChannelIds)
            val unread = db.transaction {
                PostgresServerUnreadStore(db.namedJdbc)
                    .findUnread(USER, SERVER, MEMBERSHIP, listOf(CHANNEL))
            }
            assertEquals(listOf(CHANNEL), unread.unreadChannelIds)
            assertEquals("7", read().channelSequences[CHANNEL.toString()])
            set(null, false)
            assertFalse(
                PostgresNotificationMuteStore(
                        db.namedJdbc,
                        PostgresUnreadPublicationStore(db.namedJdbc),
                    )
                    .let { db.transaction { it.read(USER, access) } }
                    .serverMuted
            )
            set(CHANNEL, true)
            db.jdbc.update("DELETE FROM membership_read_scopes WHERE membership_id=?", MEMBERSHIP)
            assertEquals(
                0,
                db.jdbc.queryForObject("SELECT count(*) FROM notification_mutes", Int::class.java),
            )
            assertFailsWith<ProjectionSynchronizationException> { set(CHANNEL, true) }
        }
    }

    @Test
    fun fullChannelPreferenceSetCanAlsoMuteItsServer() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            val channels = (1..10000).map { UUID(0L, it.toLong()) }
            val access = ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, channels)
            db.jdbc.update(
                """INSERT INTO notification_mutes(membership_id,server_id,scope_type,scope_id)
                SELECT ?, ?, 'channel',
                    ('00000000-0000-0000-0000-' || lpad(to_hex(i),12,'0'))::uuid
                FROM generate_series(1,10000) AS i""",
                MEMBERSHIP,
                SERVER,
            )
            val store =
                PostgresNotificationMuteStore(
                    db.namedJdbc,
                    PostgresUnreadPublicationStore(db.namedJdbc),
                )
            db.transaction { store.set(USER, access, null, true) }
            val state = db.transaction { store.read(USER, access) }
            assertTrue(state.serverMuted)
            assertEquals(channels.toSet(), state.mutedChannelIds.toSet())
            assertEquals(10000, state.channelSequences.size)
        }
    }

    @Test
    fun upgradesV3AndReadinessRejectsMissingMuteMigration() {
        UnreadPublicationDatabase().use { db ->
            db.start("3")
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
            assertEquals(
                7L,
                db.jdbc.queryForObject(
                    "SELECT latest_message_sequence FROM channel_activity",
                    Long::class.java,
                ),
            )
            assertTrue(
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime','notification_mutes','SELECT,INSERT,DELETE')",
                    Boolean::class.java,
                )!!
            )
            assertFalse(
                db.jdbc.queryForObject(
                    "SELECT has_table_privilege('unread_runtime','notification_mutes','TRUNCATE')",
                    Boolean::class.java,
                )!!
            )
        }
    }

    @Test
    fun currentAuthorizationAndChannelFenceRejectForeignOrDeletedTargets() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            db.seedActivity()
            val access =
                ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, listOf(CHANNEL))
            val store =
                PostgresNotificationMuteStore(
                    db.namedJdbc,
                    PostgresUnreadPublicationStore(db.namedJdbc),
                )
            val handler = NotificationMutes(ServerUnreadVisibilityPort { access }, store)
            assertFailsWith<ServerUnreadAccessDeniedException> {
                handler.set(USER, SERVER, UUID.randomUUID(), true)
            }
            val denied =
                NotificationMutes(
                    ServerUnreadVisibilityPort { ServerUnreadVisibilityDecision.Denied },
                    store,
                )
            assertFailsWith<ServerUnreadAccessDeniedException> {
                denied.set(USER, SERVER, null, true)
            }
            db.jdbc.update(
                "UPDATE channel_activity SET is_deleted=true, deleted_at=now(), deletion_event_id=?",
                UUID.randomUUID(),
            )
            assertFailsWith<ChannelNotFoundException> {
                db.transaction { store.set(USER, access, CHANNEL, true) }
            }
            val wrong = access.copy(membershipId = UUID.randomUUID())
            assertFailsWith<ProjectionSynchronizationException> {
                db.transaction { store.set(USER, wrong, null, true) }
            }
        }
    }

    @Test
    fun publicationFailureRollsBackThePreferenceAndItsInvalidationTogether() {
        UnreadPublicationDatabase().use { db ->
            db.start()
            db.seedMembership()
            val access =
                ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, listOf(CHANNEL))
            val publications = PostgresUnreadPublicationStore(db.namedJdbc)
            val failing =
                object : UnreadPublicationStore by publications {
                    override fun record(scope: UnreadPublicationScope): PendingUnreadPublication {
                        publications.record(scope)
                        throw UnreadPublicationCapacityException("forced transaction failure")
                    }
                }
            val store = PostgresNotificationMuteStore(db.namedJdbc, failing)
            assertFailsWith<UnreadPublicationCapacityException> {
                db.transaction { store.set(USER, access, CHANNEL, true) }
            }
            assertEquals(
                0,
                db.jdbc.queryForObject("SELECT count(*) FROM notification_mutes", Int::class.java),
            )
            assertEquals(0L, db.pendingCount())
        }
    }
}
