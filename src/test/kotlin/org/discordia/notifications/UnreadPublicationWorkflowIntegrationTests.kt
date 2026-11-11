package org.discordia.notifications

import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.discordia.notifications.application.*
import org.discordia.notifications.persistence.PostgresUnreadPublicationStore
import org.discordia.testconfig.DisabledRabbitListenersTestConfiguration
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.Timeout
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.context.annotation.Primary
import org.springframework.http.MediaType
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.annotation.DirtiesContext
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import tools.jackson.databind.ObjectMapper

/**
 * Real Spring writer wiring and PostgreSQL; only the external authorization decision is a fixture.
 */
@SpringBootTest(
    properties =
        [
            "CHANNEL_READ_ENABLED=true",
            "CHANNEL_UNREAD_ENABLED=true",
            "UNREAD_LIVE_ENABLED=false",
            "CHANNEL_READ_SERVICE_CREDENTIAL=disposable-test-credential",
            "RABBITMQ_HOST=localhost",
            "RABBITMQ_PORT=5672",
            "RABBITMQ_USER=guest",
            "RABBITMQ_PASSWORD=guest",
            "SMTP_HOST=localhost",
            "SMTP_PORT=3025",
            "spring.rabbitmq.listener.simple.auto-startup=false",
        ]
)
@AutoConfigureMockMvc
@Import(
    UnreadPublicationWorkflowIntegrationTests.Providers::class,
    DisabledRabbitListenersTestConfiguration::class,
)
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
@Timeout(30)
class UnreadPublicationWorkflowIntegrationTests {
    @Autowired private lateinit var mentions: MessageMentions
    @Autowired private lateinit var activity: ChannelActivityStore
    @Autowired private lateinit var reads: ChannelReadStore
    @Autowired private lateinit var memberships: MembershipStore
    @Autowired private lateinit var deletion: ChannelDeletionStore
    @Autowired private lateinit var markAll: MarkAllReadStore
    @Autowired private lateinit var unread: ServerUnreadStore
    @Autowired private lateinit var outbox: PostgresUnreadPublicationStore
    @Autowired private lateinit var jdbc: JdbcTemplate
    @Autowired private lateinit var transactionManager: PlatformTransactionManager
    @Autowired private lateinit var mvc: MockMvc
    @Autowired private lateinit var mapper: ObjectMapper

    private fun <T> transaction(action: () -> T): T =
        TransactionTemplate(transactionManager).execute { action() }!!

    private fun publications() = outbox.findPending(100)

    @BeforeEach
    fun reset() {
        database.clear()
        database.seedMembership()
        database.seedActivity()
        visibleChannels = listOf(CHANNEL)
        denied = false
        additionalVisibility = emptyMap()
    }

    @Test
    fun eachOfTheFiveWriterKindsCommitsExactlyItsExpectedScope() {
        transaction { activity.record(SERVER, CHANNEL, 8, TIME.plusSeconds(1)) }
        reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
        markAll.advance(MarkAllReadBatch(USER, SERVER, MEMBERSHIP, listOf(CHANNEL)))
        memberships.apply(SERVER, USER, MEMBERSHIP, false, 2, TIME.plusSeconds(2))
        transaction {
            deletion.recordFence(UUID.randomUUID(), SERVER, CHANNEL, TIME.plusSeconds(3))
        }
        assertEquals(
            setOf(
                activityScope(),
                readScope(),
                UnreadPublicationScope(
                    "mark_all_batch",
                    SERVER,
                    recipientUserId = USER,
                    membershipId = MEMBERSHIP,
                ),
                UnreadPublicationScope(
                    "membership",
                    SERVER,
                    recipientUserId = USER,
                    membershipId = MEMBERSHIP,
                ),
                UnreadPublicationScope("channel_fenced", SERVER, CHANNEL),
            ),
            publications().map { it.scope }.toSet(),
        )
        assertTrue(publications().all { it.scopeRevision == 1L })
        assertEquals(
            true,
            jdbc.queryForObject(
                "SELECT is_deleted FROM channel_activity WHERE channel_id = ?",
                Boolean::class.java,
                CHANNEL,
            ),
        )
        assertEquals(
            false,
            jdbc.queryForObject(
                "SELECT is_active FROM membership_read_scopes WHERE membership_id = ?",
                Boolean::class.java,
                MEMBERSHIP,
            ),
        )
    }

    @Test
    fun rollbackOfEveryWriterAlsoRollsBackItsPublication() {
        val operations =
            listOf<() -> Unit>(
                {
                    activity.record(SERVER, CHANNEL, 8, TIME.plusSeconds(1))
                    Unit
                },
                {
                    reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
                    Unit
                },
                { markAll.advance(MarkAllReadBatch(USER, SERVER, MEMBERSHIP, listOf(CHANNEL))) },
                {
                    memberships.apply(SERVER, USER, MEMBERSHIP, false, 2, TIME.plusSeconds(2))
                    Unit
                },
                { deletion.recordFence(UUID.randomUUID(), SERVER, CHANNEL, TIME.plusSeconds(3)) },
            )
        operations.forEach { write ->
            TransactionTemplate(transactionManager).executeWithoutResult { status ->
                write()
                assertEquals(1, publications().size)
                status.setRollbackOnly()
            }
            assertTrue(publications().isEmpty())
            assertEquals(
                7L,
                jdbc.queryForObject(
                    "SELECT latest_message_sequence FROM channel_activity",
                    Long::class.java,
                ),
            )
            assertEquals(
                0L,
                jdbc.queryForObject("SELECT count(*) FROM channel_reads", Long::class.java),
            )
            assertEquals(
                true,
                jdbc.queryForObject(
                    "SELECT is_active FROM membership_read_scopes",
                    Boolean::class.java,
                ),
            )
            assertEquals(
                false,
                jdbc.queryForObject("SELECT is_deleted FROM channel_activity", Boolean::class.java),
            )
        }
    }

    @Test
    fun duplicateReorderedAndEqualOrLowerReadsDoNotAdvancePublication() {
        transaction { activity.record(SERVER, CHANNEL, 9, TIME.plusSeconds(1)) }
        reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
        memberships.apply(SERVER, USER, MEMBERSHIP, true, 2, TIME.plusSeconds(2))
        val before = publications().associateBy { it.scope }
        val readAt =
            jdbc.queryForObject("SELECT read_at FROM channel_reads", java.sql.Timestamp::class.java)
        transaction { activity.record(SERVER, CHANNEL, 9, TIME.plusSeconds(9)) }
        transaction { activity.record(SERVER, CHANNEL, 8, TIME.plusSeconds(9)) }
        reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
        reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 6)
        memberships.apply(SERVER, USER, MEMBERSHIP, true, 2, TIME.plusSeconds(2))
        memberships.apply(SERVER, USER, MEMBERSHIP, true, 1, TIME)
        assertEquals(before, publications().associateBy { it.scope })
        assertEquals(
            readAt,
            jdbc.queryForObject("SELECT read_at FROM channel_reads", java.sql.Timestamp::class.java),
        )
    }

    @Test
    fun eachChangedMarkAllBatchCommitsAndALaterFailurePreservesEarlierProgress() {
        visibleChannels = List(101) { UUID(0, (it + 1).toLong()) }
        visibleChannels.forEach { database.seedActivity(it) }
        val last = visibleChannels.last()
        jdbc.execute(
            """CREATE FUNCTION fail_unread_last_batch() RETURNS trigger LANGUAGE plpgsql AS ${'$'}${'$'} BEGIN IF NEW.channel_id = '$last'::uuid THEN RAISE EXCEPTION 'synthetic last batch failure'; END IF; RETURN NEW; END ${'$'}${'$'}"""
        )
        jdbc.execute(
            "CREATE TRIGGER fail_unread_last_batch BEFORE INSERT ON channel_reads FOR EACH ROW EXECUTE FUNCTION fail_unread_last_batch()"
        )
        try {
            val response =
                mvc.perform(
                        post("/api/v1/notifications/read-all").header("X-Discordia-User-Id", USER)
                    )
                    .andReturn()
                    .response
            assertEquals(503, response.status)
            assertFalse(response.contentAsString.contains("synthetic"))
            assertEquals(
                100L,
                jdbc.queryForObject("SELECT count(*) FROM channel_reads", Long::class.java),
            )
            assertEquals(1L, publications().single().scopeRevision)
            assertEquals("mark_all_batch", publications().single().scope.change)
        } finally {
            jdbc.execute("DROP TRIGGER fail_unread_last_batch ON channel_reads")
            jdbc.execute("DROP FUNCTION fail_unread_last_batch()")
        }
        assertEquals(
            204,
            mvc.perform(post("/api/v1/notifications/read-all").header("X-Discordia-User-Id", USER))
                .andReturn()
                .response
                .status,
        )
        assertEquals(
            101L,
            jdbc.queryForObject("SELECT count(*) FROM channel_reads", Long::class.java),
        )
        assertEquals(2L, publications().single().scopeRevision)
        assertEquals(
            204,
            mvc.perform(post("/api/v1/notifications/read-all").header("X-Discordia-User-Id", USER))
                .andReturn()
                .response
                .status,
        )
        assertEquals(2L, publications().single().scopeRevision)
    }

    @Test
    fun activityRacingWithPerChannelReadRemainsUnreadAboveItsCutoff() {
        val start = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(2)
        try {
            val read = executor.submit {
                check(start.await(5, TimeUnit.SECONDS))
                reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
            }
            val arrival = executor.submit {
                check(start.await(5, TimeUnit.SECONDS))
                transaction { activity.record(SERVER, CHANNEL, 9, TIME.plusSeconds(9)) }
            }
            start.countDown()
            read.get(10, TimeUnit.SECONDS)
            arrival.get(10, TimeUnit.SECONDS)
            assertEquals(
                listOf(CHANNEL),
                unread.findUnread(USER, SERVER, MEMBERSHIP, listOf(CHANNEL)).unreadChannelIds,
            )
            assertEquals(
                setOf(activityScope(), readScope()),
                publications().map { it.scope }.toSet(),
            )
        } finally {
            start.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun arrivalBlockedBehindMarkAllCutoffRemainsUnreadAfterBothTransactionsCommit() {
        val captured = CountDownLatch(1)
        val release = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(2)
        try {
            val batch = executor.submit {
                transaction {
                    markAll.advance(MarkAllReadBatch(USER, SERVER, MEMBERSHIP, listOf(CHANNEL)))
                    captured.countDown()
                    check(release.await(5, TimeUnit.SECONDS))
                }
            }
            assertTrue(captured.await(5, TimeUnit.SECONDS))
            val arrival = executor.submit {
                transaction { activity.record(SERVER, CHANNEL, 9, TIME.plusSeconds(9)) }
            }
            awaitUnread("arrival waiting for the captured activity row") {
                jdbc.queryForObject(
                    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
                    Long::class.java,
                )!! > 0
            }
            release.countDown()
            batch.get(10, TimeUnit.SECONDS)
            arrival.get(10, TimeUnit.SECONDS)
            assertEquals(
                listOf(CHANNEL),
                unread.findUnread(USER, SERVER, MEMBERSHIP, listOf(CHANNEL)).unreadChannelIds,
            )
            assertEquals(
                7L,
                jdbc.queryForObject("SELECT read_sequence FROM channel_reads", Long::class.java),
            )
            assertEquals(
                setOf("mark_all_batch", "channel_activity"),
                publications().map { it.scope.change }.toSet(),
            )
        } finally {
            release.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun departureRejoinAndDeletedChannelFenceCannotRestoreOldReadsOrActivity() {
        reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
        memberships.apply(SERVER, USER, MEMBERSHIP, false, 2, TIME.plusSeconds(2))
        val rejoined = UUID.randomUUID()
        memberships.apply(SERVER, USER, rejoined, true, 3, TIME.plusSeconds(3))
        assertFails { reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7) }
        assertFails { reads.advance(UUID.randomUUID(), SERVER, rejoined, CHANNEL, 7) }
        assertEquals(
            listOf(CHANNEL),
            unread.findUnread(USER, SERVER, rejoined, listOf(CHANNEL)).unreadChannelIds,
        )
        val before = publications().associateBy { it.scope }
        memberships.apply(SERVER, USER, MEMBERSHIP, true, 1, TIME)
        assertEquals(before, publications().associateBy { it.scope })
        val eventId = UUID.randomUUID()
        transaction { deletion.recordFence(eventId, SERVER, CHANNEL, TIME.plusSeconds(4)) }
        val fenced = publications().single { it.scope.change == "channel_fenced" }
        transaction { deletion.recordFence(eventId, SERVER, CHANNEL, TIME.plusSeconds(4)) }
        transaction { activity.record(SERVER, CHANNEL, 100, TIME.plusSeconds(5)) }
        assertFails { reads.advance(USER, SERVER, rejoined, CHANNEL, 7) }
        deletion.cleanDeletedChannel(CHANNEL)
        deletion.cleanDeletedChannel(CHANNEL)
        assertEquals(fenced, publications().single { it.scope.change == "channel_fenced" })
        assertTrue(
            unread.findUnread(USER, SERVER, rejoined, listOf(CHANNEL)).unreadChannelIds.isEmpty()
        )
    }

    @Test
    fun disabledLiveGateStillWritesDurableWorkAndServesAuthorizedSnapshots() {
        transaction { activity.record(SERVER, CHANNEL, 8, TIME.plusSeconds(1)) }
        val response =
            mvc.perform(
                    get("/api/v1/notifications/servers/$SERVER/unread")
                        .header("X-Discordia-User-Id", USER)
                )
                .andReturn()
                .response
        assertEquals(200, response.status)
        assertEquals(
            mapper.readTree(
                """{"server_id":"$SERVER","has_unread":true,"unread_channel_ids":["$CHANNEL"]}"""
            ),
            mapper.readTree(response.contentAsString),
        )
        assertEquals(1, publications().size)
        denied = true
        assertEquals(
            404,
            mvc.perform(
                    get("/api/v1/notifications/servers/$SERVER/unread")
                        .header("X-Discordia-User-Id", USER)
                )
                .andReturn()
                .response
                .status,
        )
        assertEquals(
            401,
            mvc.perform(get("/api/v1/notifications/servers/$SERVER/unread"))
                .andReturn()
                .response
                .status,
        )
    }

    @Test
    fun saturatedHttpReadAndMarkAllFailAtomicallyWithSanitized503WhileGetStillWorks() {
        database.fillPending()
        val request =
            put("/api/v1/notifications/servers/$SERVER/channels/$CHANNEL/read-progress")
                .header("X-Discordia-User-Id", USER)
                .contentType(MediaType.APPLICATION_JSON)
                .content("""{"sequence":"7"}""")
        val read = mvc.perform(request).andReturn().response
        assertEquals(503, read.status)
        val all =
            mvc.perform(post("/api/v1/notifications/read-all").header("X-Discordia-User-Id", USER))
                .andReturn()
                .response
        assertEquals(503, all.status)
        listOf(
                read to "/api/v1/notifications/servers/$SERVER/channels/$CHANNEL/read-progress",
                all to "/api/v1/notifications/read-all",
            )
            .forEach { (response, expectedInstance) ->
                assertTrue(
                    checkNotNull(response.contentType)
                        .startsWith(MediaType.APPLICATION_PROBLEM_JSON_VALUE)
                )
                val problem = mapper.readTree(response.contentAsString)
                listOf("title", "detail").forEach { field ->
                    val message = problem[field].stringValue()
                    assertEquals("Notification state is temporarily unavailable", message)
                    listOf("100000", "capacity", "exception").forEach {
                        assertFalse(message.contains(it, ignoreCase = true), "$field: $it")
                    }
                }
                assertEquals(expectedInstance, problem["instance"].stringValue())
                listOf("unread_publication_outbox", "SQLException", "jdbc:", "password").forEach {
                    assertFalse(response.contentAsString.contains(it), it)
                }
            }
        assertEquals(
            0L,
            jdbc.queryForObject("SELECT count(*) FROM channel_reads", Long::class.java),
        )
        assertEquals(100_000L, database.pendingCount())
        val snapshot =
            mvc.perform(
                    get("/api/v1/notifications/servers/$SERVER/unread")
                        .header("X-Discordia-User-Id", USER)
                )
                .andReturn()
                .response
        assertEquals(200, snapshot.status)
        assertEquals(1, mapper.readTree(snapshot.contentAsString)["unread_channel_ids"].size())
    }

    @Test
    fun saturationInALaterServerKeepsTheEarlierMarkAllBatchCommittedForSafeRetry() {
        val otherServer = UUID.fromString("20000000-0000-4000-8000-000000000001")
        val otherMembership = UUID.randomUUID()
        val otherChannel = UUID.randomUUID()
        jdbc.update(
            "INSERT INTO membership_read_scopes(membership_id, server_id, user_id, access_version, changed_at) VALUES (?, ?, ?, 1, now())",
            otherMembership,
            otherServer,
            USER,
        )
        jdbc.update(
            "INSERT INTO channel_activity(channel_id, server_id, latest_message_sequence, latest_message_at) VALUES (?, ?, 7, now())",
            otherChannel,
            otherServer,
        )
        additionalVisibility =
            mapOf(
                otherServer to
                    ServerUnreadVisibilityDecision.Allowed(
                        otherServer,
                        otherMembership,
                        1,
                        listOf(otherChannel),
                    )
            )
        database.fillPending(99_999)
        val response =
            mvc.perform(post("/api/v1/notifications/read-all").header("X-Discordia-User-Id", USER))
                .andReturn()
                .response
        assertEquals(503, response.status)
        assertEquals(
            1L,
            jdbc.queryForObject(
                "SELECT count(*) FROM channel_reads WHERE membership_id = ? AND read_sequence = 7",
                Long::class.java,
                MEMBERSHIP,
            ),
        )
        assertEquals(
            0L,
            jdbc.queryForObject(
                "SELECT count(*) FROM channel_reads WHERE membership_id = ?",
                Long::class.java,
                otherMembership,
            ),
        )
        assertEquals(
            1L,
            jdbc.queryForObject(
                "SELECT scope_revision FROM unread_publication_outbox WHERE change = 'mark_all_batch' AND server_id = ?",
                Long::class.java,
                SERVER,
            ),
        )
        jdbc.update("DELETE FROM unread_publication_outbox WHERE change = 'channel_activity'")
        assertEquals(
            204,
            mvc.perform(post("/api/v1/notifications/read-all").header("X-Discordia-User-Id", USER))
                .andReturn()
                .response
                .status,
        )
        assertEquals(
            2L,
            jdbc.queryForObject("SELECT count(*) FROM channel_reads", Long::class.java),
        )
        assertEquals(2, publications().size)
        assertTrue(
            publications().all { it.scope.change == "mark_all_batch" && it.scopeRevision == 1L }
        )
    }

    @Test
    fun wrongServerOrUserCannotCreatePublicationAndAnEmptyMarkAllBatchIsANoOp() {
        val before = publications()
        assertFails {
            transaction { activity.record(UUID.randomUUID(), CHANNEL, 8, TIME.plusSeconds(1)) }
        }
        assertFails { reads.advance(UUID.randomUUID(), SERVER, MEMBERSHIP, CHANNEL, 7) }
        markAll.advance(MarkAllReadBatch(USER, SERVER, MEMBERSHIP, listOf(UUID.randomUUID())))
        assertEquals(before, publications())
        assertEquals(
            0L,
            jdbc.queryForObject("SELECT count(*) FROM channel_reads", Long::class.java),
        )
    }

    @Test
    fun optInMentionSnapshotUsesTrustedUserVisibilityAndExistingReadInvalidation() {
        mentions.handle(
            org.discordia.notifications.contract.EventEnvelope(
                UUID.randomUUID(),
                org.discordia.notifications.contract.EventTypes.MESSAGE_MENTIONS_CREATED,
                TIME,
                org.discordia.notifications.contract.MessageMentionsCreatedPayload(
                    SERVER,
                    CHANNEL,
                    UUID.randomUUID(),
                    7,
                    listOf(org.discordia.notifications.contract.MentionRecipient(USER, MEMBERSHIP)),
                ),
            )
        )
        fun request(query: String = "") =
            mvc.perform(
                    get("/api/v1/notifications/servers/$SERVER/unread$query")
                        .header("X-Discordia-User-Id", USER)
                )
                .andReturn()
                .response
        assertFalse(mapper.readTree(request().contentAsByteArray).has("mention_state"))
        val combined = request("?include_mentions=true&include_alert_state=true")
        assertEquals(200, combined.status)
        val body = mapper.readTree(combined.contentAsByteArray)
        assertEquals(
            "7",
            body["mention_state"]["channel_sequences"][CHANNEL.toString()].stringValue(),
        )
        assertEquals(MEMBERSHIP.toString(), body["mention_state"]["membership_id"].stringValue())
        assertTrue(body.has("alert_state"))
        visibleChannels = emptyList()
        assertEquals(
            0,
            mapper
                .readTree(request("?include_mentions=true").contentAsByteArray)["mention_state"][
                    "channel_sequences"]
                .size(),
        )
        visibleChannels = listOf(CHANNEL)
        reads.advance(USER, SERVER, MEMBERSHIP, CHANNEL, 7)
        assertEquals(
            0,
            mapper
                .readTree(request("?include_mentions=true").contentAsByteArray)["mention_state"][
                    "channel_sequences"]
                .size(),
        )
        denied = true
        assertEquals(404, request("?include_mentions=true").status)
    }

    @TestConfiguration(proxyBeanMethods = false)
    class Providers {
        @Bean
        @Primary
        fun visibility(): ServerUnreadVisibilityPort = ServerUnreadVisibilityPort {
            when {
                denied || it.userId != USER -> ServerUnreadVisibilityDecision.Denied
                it.serverId == SERVER ->
                    ServerUnreadVisibilityDecision.Allowed(SERVER, MEMBERSHIP, 1, visibleChannels)
                else -> additionalVisibility[it.serverId] ?: ServerUnreadVisibilityDecision.Denied
            }
        }

        @Bean
        @Primary
        fun channelAccess(): ChannelAccessDecisionPort = ChannelAccessDecisionPort {
            if (it.userId == USER && it.serverId == SERVER && it.channelId == CHANNEL)
                ChannelAccessDecision.Allowed(SERVER, MEMBERSHIP, 1)
            else ChannelAccessDecision.Denied
        }

        @Bean
        @Primary
        fun committedSequence(): CommittedChannelSequencePort = CommittedChannelSequencePort {
            CommittedChannelSequenceDecision.Committed(it.serverId, it.channelId, it.sequence)
        }
    }

    companion object {
        private val database = UnreadPublicationDatabase().also { it.start() }
        @Volatile private var visibleChannels = listOf(CHANNEL)
        @Volatile private var denied = false
        @Volatile
        private var additionalVisibility = emptyMap<UUID, ServerUnreadVisibilityDecision.Allowed>()

        @DynamicPropertySource
        @JvmStatic
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("DATABASE_HOST") { database.postgres.host }
            registry.add("DATABASE_PORT") { database.postgres.firstMappedPort }
            registry.add("DATABASE_NAME") { database.postgres.databaseName }
            registry.add("DATABASE_USER") { database.postgres.username }
            registry.add("DATABASE_PASSWORD") { database.postgres.password }
        }

        @AfterAll @JvmStatic fun stop() = database.close()
    }
}
