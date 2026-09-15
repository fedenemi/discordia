package org.discordia.notifications.persistence

import java.sql.DriverManager
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import org.discordia.notifications.application.RecoveryAttemptCompletion
import org.discordia.notifications.application.RecoveryJobAcceptance
import org.discordia.notifications.application.RecoveryJobClaim
import org.discordia.notifications.application.RecoveryJobConflictException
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
        assertEquals(RecoveryJobAcceptance.ACCEPTED, store.accept(EVENT, NOW))
        assertEquals(RecoveryJobAcceptance.DUPLICATE, store.accept(EVENT, NOW.plusSeconds(1)))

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
                ),
                NOW,
            )
        }
        assertFailsWith<RecoveryJobConflictException> {
            store.accept(EVENT.copy(id = UUID.randomUUID()), NOW)
        }
    }

    @Test
    fun storesAlreadyExpiredWorkWithoutProtectedMaterialOrAttempt() {
        val expired = EVENT.copy(payload = EVENT.payload.copy(expiresAt = NOW))

        assertEquals(RecoveryJobAcceptance.EXPIRED, store.accept(expired, NOW))

        assertEquals("expired", jobRow().status)
        assertNull(jobRow().protectedPayload)
        assertEquals(0, attemptCount())
    }

    @Test
    fun claimCreatesOneLeaseAndAttemptThenSentCompletionErasesProtectedWork() {
        store.accept(EVENT, NOW)

        val claim =
            store.claim(EVENT_ID, NOW.plusSeconds(1), LEASE_ID, NOW.plusSeconds(31))
                as RecoveryJobClaim.Claimed

        assertEquals(EVENT_ID, claim.email.sourceEventId)
        assertEquals(
            RecoveryJobClaim.Unavailable,
            store.claim(EVENT_ID, NOW.plusSeconds(2), UUID.randomUUID(), NOW.plusSeconds(32)),
        )
        assertEquals("sending", jobRow().status)
        assertEquals(1, attemptCount())
        assertEquals("started", attemptStatus())

        store.complete(
            claim.email,
            RecoveryAttemptCompletion.SENT,
            "smtp_accepted",
            NOW.plusSeconds(3),
        )

        val completed = jobRow()
        assertEquals("sent", completed.status)
        assertNull(completed.protectedPayload)
        assertEquals("sent", attemptStatus())
        assertEquals("smtp_accepted", attemptOutcome())
    }

    @Test
    fun expiresPendingWorkAtClaimTimeWithoutAllocatingAnAttempt() {
        store.accept(EVENT, NOW)

        val claim =
            store.claim(
                EVENT_ID,
                EVENT.payload.expiresAt,
                LEASE_ID,
                EVENT.payload.expiresAt.plusSeconds(30),
            )

        assertEquals(RecoveryJobClaim.Expired, claim)
        assertEquals("expired", jobRow().status)
        assertNull(jobRow().protectedPayload)
        assertEquals(0, attemptCount())
    }

    @Test
    fun wrongLeaseCannotPartiallyCompleteTheAttempt() {
        store.accept(EVENT, NOW)
        val claim =
            (store.claim(EVENT_ID, NOW.plusSeconds(1), LEASE_ID, NOW.plusSeconds(31))
                    as RecoveryJobClaim.Claimed)
                .email

        assertFailsWith<IllegalStateException> {
            store.complete(
                claim.copy(leaseId = UUID.randomUUID()),
                RecoveryAttemptCompletion.SENT,
                "smtp_accepted",
                NOW.plusSeconds(2),
            )
        }

        assertEquals("sending", jobRow().status)
        assertEquals("started", attemptStatus())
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

    private fun attemptStatus(): String =
        requireNotNull(
            jdbc.queryForObject("SELECT status FROM email_delivery_attempts", String::class.java)
        )

    private fun attemptOutcome(): String =
        requireNotNull(
            jdbc.queryForObject(
                "SELECT outcome_code FROM email_delivery_attempts",
                String::class.java,
            )
        )

    private data class JobRow(
        val status: String,
        val protectedPayload: ByteArray?,
        val fingerprintSize: Int,
    )

    companion object {
        private const val RUNTIME_ROLE = "notifications_recovery_test"
        private val NOW = Instant.parse("2026-09-15T12:00:00Z")
        private val EVENT_ID = UUID.fromString("00000000-0000-0000-0000-000000000501")
        private val USER_ID = UUID.fromString("00000000-0000-0000-0000-000000000502")
        private val RESET_ID = UUID.fromString("00000000-0000-0000-0000-000000000503")
        private val LEASE_ID = UUID.fromString("00000000-0000-0000-0000-000000000504")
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
