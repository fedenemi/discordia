package org.discordia.notifications.persistence

import java.sql.DriverManager
import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import org.discordia.notifications.application.RecoveryAttemptCompletion
import org.discordia.notifications.application.RecoveryCompletion
import org.discordia.notifications.application.RecoveryEmailRetryPolicy
import org.discordia.notifications.application.RecoveryJobAcceptance
import org.discordia.notifications.application.RecoveryJobClaim
import org.discordia.notifications.application.RecoveryJobConflictException
import org.discordia.notifications.application.RecoveryJobDisposition
import org.discordia.notifications.contract.Base64Url
import org.discordia.notifications.contract.EventTypes
import org.discordia.notifications.contract.PasswordRecoveryRequestedEvent
import org.discordia.notifications.contract.PasswordRecoveryRequestedPayload
import org.discordia.notifications.contract.ProtectedRecoveryEnvelope
import org.flywaydb.core.Flyway
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate
import org.springframework.jdbc.datasource.DataSourceTransactionManager
import org.springframework.jdbc.datasource.DriverManagerDataSource
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import org.testcontainers.postgresql.PostgreSQLContainer
import org.testcontainers.utility.DockerImageName
import tools.jackson.databind.ObjectMapper
import tools.jackson.databind.json.JsonMapper
import tools.jackson.module.kotlin.KotlinModule

@Testcontainers(disabledWithoutDocker = true)
class PostgresRecoveryEmailStoreIntegrationTests {
    private val dataSource =
        DriverManagerDataSource(postgres.jdbcUrl, postgres.username, postgres.password)
    private val jdbc = JdbcTemplate(dataSource)
    private val objectMapper: ObjectMapper =
        JsonMapper.builder().addModule(KotlinModule.Builder().build()).build()
    private val store =
        PostgresRecoveryEmailStore(
            NamedParameterJdbcTemplate(dataSource),
            objectMapper,
            DataSourceTransactionManager(dataSource),
        )

    @BeforeEach
    fun clearRecoveryWork() {
        jdbc.update("DELETE FROM email_delivery_attempts")
        jdbc.update("DELETE FROM recovery_email_jobs")
    }

    @Test
    fun persistsProtectedWorkAndAcceptsOnlyEquivalentDuplicates() {
        assertEquals(RecoveryJobAcceptance.ACCEPTED, store.accept(EVENT))
        assertEquals(RecoveryJobAcceptance.DUPLICATE, store.accept(EVENT))

        val row = jobRow()
        assertEquals("pending", row.status)
        assertNotNull(row.protectedPayload)
        assertEquals(32, row.fingerprintSize)
        assertEquals(
            1,
            jdbc.queryForObject("SELECT count(*) FROM recovery_email_jobs", Int::class.java),
        )

        assertFailsWith<RecoveryJobConflictException> {
            store.accept(
                EVENT.copy(
                    payload =
                        EVENT.payload.copy(expiresAt = EVENT.payload.expiresAt.minusSeconds(1))
                )
            )
        }
        assertFailsWith<RecoveryJobConflictException> {
            store.accept(EVENT.copy(id = UUID.randomUUID()))
        }
    }

    @Test
    fun storesAlreadyExpiredWorkWithoutProtectedMaterialOrAttempt() {
        val expired =
            EVENT.copy(payload = EVENT.payload.copy(expiresAt = Instant.now().minusSeconds(1)))

        assertEquals(RecoveryJobAcceptance.EXPIRED, store.accept(expired))

        assertEquals("expired", jobRow().status)
        assertNull(jobRow().protectedPayload)
        assertEquals(0, attemptCount())
    }

    @Test
    fun claimCreatesOneLeaseAndAttemptThenSentCompletionErasesProtectedWork() {
        store.accept(EVENT)

        val claim = store.claim(EVENT_ID, LEASE_ID, LEASE_DURATION) as RecoveryJobClaim.Claimed

        assertEquals(EVENT_ID, claim.email.sourceEventId)
        assertEquals(
            RecoveryJobClaim.Unavailable,
            store.claim(EVENT_ID, UUID.randomUUID(), LEASE_DURATION),
        )
        assertEquals("sending", jobRow().status)
        assertEquals(1, attemptCount())
        assertEquals("started", attemptStatus())

        store.complete(
            claim.email,
            RecoveryCompletion(
                RecoveryAttemptCompletion.SENT,
                RecoveryJobDisposition.SENT,
                "smtp_accepted",
            ),
        )

        val completed = jobRow()
        assertEquals("sent", completed.status)
        assertNull(completed.protectedPayload)
        assertEquals("sent", attemptStatus())
        assertEquals("smtp_accepted", attemptOutcome())
    }

    @Test
    fun expiresPendingWorkAtClaimTimeWithoutAllocatingAnAttempt() {
        store.accept(EVENT)
        jdbc.update(
            "UPDATE recovery_email_jobs SET expires_at = CURRENT_TIMESTAMP WHERE source_event_id = ?",
            EVENT_ID,
        )

        val claim = store.claim(EVENT_ID, LEASE_ID, LEASE_DURATION)

        assertEquals(RecoveryJobClaim.Expired, claim)
        assertEquals("expired", jobRow().status)
        assertNull(jobRow().protectedPayload)
        assertEquals(0, attemptCount())
    }

    @Test
    fun wrongLeaseCannotPartiallyCompleteTheAttempt() {
        store.accept(EVENT)
        val claim =
            (store.claim(EVENT_ID, LEASE_ID, LEASE_DURATION) as RecoveryJobClaim.Claimed).email

        assertFailsWith<IllegalStateException> {
            store.complete(
                claim.copy(leaseId = UUID.randomUUID()),
                RecoveryCompletion(
                    RecoveryAttemptCompletion.SENT,
                    RecoveryJobDisposition.SENT,
                    "smtp_accepted",
                ),
            )
        }

        assertEquals("sending", jobRow().status)
        assertEquals("started", attemptStatus())
    }

    @Test
    fun transientCompletionRetainsPayloadAndMakesTheNextAttemptDue() {
        store.accept(EVENT)
        val first =
            (store.claim(EVENT_ID, LEASE_ID, LEASE_DURATION) as RecoveryJobClaim.Claimed).email
        store.complete(
            first,
            RecoveryCompletion(
                RecoveryAttemptCompletion.TRANSIENT_FAILURE,
                RecoveryJobDisposition.RETRY,
                "smtp_transient_failure",
                Duration.ofSeconds(30),
            ),
        )

        assertEquals("pending", jobRow().status)
        assertNotNull(jobRow().protectedPayload)
        assertEquals("transient_failure", attemptStatus(1))
        assertEquals(
            RecoveryJobClaim.Unavailable,
            store.claimNext(UUID.randomUUID(), LEASE_DURATION),
        )
        jdbc.update(
            "UPDATE recovery_email_jobs SET next_attempt_at = CURRENT_TIMESTAMP - INTERVAL '1 second' " +
                "WHERE source_event_id = ?",
            EVENT_ID,
        )
        val second = store.claimNext(UUID.randomUUID(), LEASE_DURATION) as RecoveryJobClaim.Claimed
        assertEquals(2, second.email.attemptNumber)
        assertEquals("started", attemptStatus(2))
    }

    @Test
    fun expiredLeaseBecomesUnknownBeforeTheNextAttemptIsClaimed() {
        store.accept(EVENT)
        val first =
            (store.claim(EVENT_ID, LEASE_ID, LEASE_DURATION) as RecoveryJobClaim.Claimed).email
        jdbc.update(
            "UPDATE recovery_email_jobs SET lease_expires_at = CURRENT_TIMESTAMP - INTERVAL '1 second' " +
                "WHERE source_event_id = ?",
            EVENT_ID,
        )

        val second = store.claimNext(UUID.randomUUID(), LEASE_DURATION) as RecoveryJobClaim.Claimed

        assertEquals(2, second.email.attemptNumber)
        assertEquals("unknown", attemptStatus(1))
        assertEquals("lease_expired", attemptOutcome(1))
        assertEquals("started", attemptStatus(2))
        assertFailsWith<IllegalStateException> {
            store.complete(
                first,
                RecoveryCompletion(
                    RecoveryAttemptCompletion.SENT,
                    RecoveryJobDisposition.SENT,
                    "smtp_accepted",
                ),
            )
        }
    }

    @Test
    fun retryScheduleUsesDatabaseTimeAsItsOnlyTimestampAuthority() {
        store.accept(EVENT)
        val claim =
            (store.claim(EVENT_ID, LEASE_ID, LEASE_DURATION) as RecoveryJobClaim.Claimed).email

        val disposition =
            store.complete(
                claim,
                RecoveryCompletion(
                    RecoveryAttemptCompletion.TRANSIENT_FAILURE,
                    RecoveryJobDisposition.RETRY,
                    "smtp_transient_failure",
                    Duration.ofSeconds(1),
                ),
            )

        assertEquals(RecoveryJobDisposition.RETRY, disposition)
        assertEquals(
            1.0,
            jdbc.queryForObject(
                "SELECT EXTRACT(EPOCH FROM (next_attempt_at - updated_at)) " +
                    "FROM recovery_email_jobs WHERE source_event_id = ?",
                Double::class.java,
                EVENT_ID,
            ),
        )
    }

    @Test
    fun retryThatReachesDatabaseExpiryTerminalizesAndErasesProtectedWork() {
        val expiringEvent =
            EVENT.copy(payload = EVENT.payload.copy(expiresAt = Instant.now().plusSeconds(5)))
        store.accept(expiringEvent)
        val claim =
            (store.claim(EVENT_ID, LEASE_ID, LEASE_DURATION) as RecoveryJobClaim.Claimed).email

        val disposition =
            store.complete(
                claim,
                RecoveryCompletion(
                    RecoveryAttemptCompletion.TRANSIENT_FAILURE,
                    RecoveryJobDisposition.RETRY,
                    "smtp_transient_failure",
                    Duration.ofSeconds(10),
                ),
            )

        assertEquals(RecoveryJobDisposition.EXPIRED, disposition)
        assertEquals("expired", jobRow().status)
        assertNull(jobRow().protectedPayload)
        assertEquals("smtp_retry_after_expiry", attemptOutcome())
    }

    @Test
    fun fifthTransientAttemptTerminalizesAndErasesProtectedWork() {
        store.accept(EVENT)
        var claim =
            (store.claim(EVENT_ID, LEASE_ID, LEASE_DURATION) as RecoveryJobClaim.Claimed).email

        repeat(RecoveryEmailRetryPolicy.MAX_ATTEMPTS) { index ->
            val finalAttempt = index + 1 == RecoveryEmailRetryPolicy.MAX_ATTEMPTS
            store.complete(
                claim,
                RecoveryCompletion(
                    RecoveryAttemptCompletion.TRANSIENT_FAILURE,
                    if (finalAttempt) {
                        RecoveryJobDisposition.FAILED
                    } else {
                        RecoveryJobDisposition.RETRY
                    },
                    if (finalAttempt) "smtp_attempts_exhausted" else "smtp_transient_failure",
                    if (finalAttempt) null else Duration.ofSeconds(1),
                ),
            )
            if (!finalAttempt) {
                jdbc.update(
                    "UPDATE recovery_email_jobs SET next_attempt_at = CURRENT_TIMESTAMP - INTERVAL '1 second' " +
                        "WHERE source_event_id = ?",
                    EVENT_ID,
                )
                claim =
                    (store.claimNext(UUID.randomUUID(), LEASE_DURATION) as RecoveryJobClaim.Claimed)
                        .email
            }
        }

        assertEquals("failed", jobRow().status)
        assertNull(jobRow().protectedPayload)
        assertEquals(RecoveryEmailRetryPolicy.MAX_ATTEMPTS, attemptCount())
        assertEquals(
            List(RecoveryEmailRetryPolicy.MAX_ATTEMPTS) { "transient_failure" },
            attemptStatuses(),
        )
    }

    @Test
    fun concurrentDueClaimsOwnDistinctJobs() {
        val secondEvent =
            EVENT.copy(
                id = UUID.fromString("00000000-0000-0000-0000-000000000511"),
                payload =
                    EVENT.payload.copy(
                        resetId = UUID.fromString("00000000-0000-0000-0000-000000000512")
                    ),
            )
        store.accept(EVENT)
        store.accept(secondEvent)
        val ready = CountDownLatch(2)
        val start = CountDownLatch(1)
        val executor = Executors.newFixedThreadPool(2)
        try {
            val claims =
                List(2) {
                    executor.submit<RecoveryJobClaim> {
                        ready.countDown()
                        check(start.await(5, TimeUnit.SECONDS))
                        store.claimNext(UUID.randomUUID(), LEASE_DURATION)
                    }
                }
            check(ready.await(5, TimeUnit.SECONDS))
            start.countDown()

            val claimedIds =
                claims
                    .map { it.get(5, TimeUnit.SECONDS) as RecoveryJobClaim.Claimed }
                    .map { it.email.sourceEventId }
                    .toSet()

            assertEquals(setOf(EVENT.id, secondEvent.id), claimedIds)
        } finally {
            executor.shutdownNow()
        }
    }

    private fun jobRow(): JobRow =
        jdbc
            .query(
                """
                SELECT status, protected_payload, octet_length(envelope_fingerprint) AS fingerprint_size
                FROM recovery_email_jobs
                WHERE source_event_id = ?
                """
                    .trimIndent(),
                { result, _ ->
                    JobRow(
                        result.getString("status"),
                        result.getBytes("protected_payload"),
                        result.getInt("fingerprint_size"),
                    )
                },
                EVENT_ID,
            )
            .single()

    private fun attemptCount(): Int =
        jdbc.queryForObject("SELECT count(*) FROM email_delivery_attempts", Int::class.java) ?: -1

    private fun attemptStatus(attemptNumber: Int? = null): String =
        requireNotNull(
            jdbc.queryForObject(
                "SELECT status FROM email_delivery_attempts" +
                    if (attemptNumber == null) "" else " WHERE attempt_number = $attemptNumber",
                String::class.java,
            )
        )

    private fun attemptOutcome(attemptNumber: Int? = null): String =
        requireNotNull(
            jdbc.queryForObject(
                "SELECT outcome_code FROM email_delivery_attempts" +
                    if (attemptNumber == null) "" else " WHERE attempt_number = $attemptNumber",
                String::class.java,
            )
        )

    private fun attemptStatuses(): List<String> =
        jdbc
            .queryForList(
                "SELECT status FROM email_delivery_attempts ORDER BY attempt_number",
                String::class.java,
            )
            .map(::requireNotNull)

    private data class JobRow(
        val status: String,
        val protectedPayload: ByteArray?,
        val fingerprintSize: Int,
    )

    companion object {
        private const val RUNTIME_ROLE = "notifications_recovery_test"
        private val NOW = Instant.now().truncatedTo(ChronoUnit.MICROS).minusSeconds(1)
        private val EVENT_ID = UUID.fromString("00000000-0000-0000-0000-000000000501")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000502")
        private val RESET_ID = UUID.fromString("00000000-0000-0000-0000-000000000503")
        private val LEASE_ID = UUID.fromString("00000000-0000-0000-0000-000000000504")
        private val LEASE_DURATION = Duration.ofSeconds(30)
        private val EVENT =
            PasswordRecoveryRequestedEvent(
                id = EVENT_ID,
                type = EventTypes.PASSWORD_RECOVERY_REQUESTED,
                occurredAt = NOW,
                payload =
                    PasswordRecoveryRequestedPayload(
                        userId = USER_ID,
                        resetId = RESET_ID,
                        expiresAt = NOW.plusSeconds(3600),
                        protectedEnvelope =
                            ProtectedRecoveryEnvelope(
                                version = 1,
                                keyId = "recovery-key-v1",
                                nonce = Base64Url.encode(ByteArray(12)),
                                ciphertext = Base64Url.encode(ByteArray(16)),
                            ),
                    ),
            )

        @Container
        @JvmField
        val postgres =
            PostgreSQLContainer(DockerImageName.parse("postgres:18.6-bookworm"))
                .withDatabaseName("discordia_notifications_recovery_test")

        @JvmStatic
        @BeforeAll
        fun migrate() {
            DriverManager.getConnection(postgres.jdbcUrl, postgres.username, postgres.password)
                .use { connection ->
                    connection.createStatement().use { statement ->
                        statement.execute("CREATE ROLE $RUNTIME_ROLE")
                    }
                }
            Flyway.configure()
                .dataSource(postgres.jdbcUrl, postgres.username, postgres.password)
                .locations("classpath:db/migration")
                .placeholders(mapOf("runtime_role" to RUNTIME_ROLE))
                .load()
                .migrate()
        }
    }
}
