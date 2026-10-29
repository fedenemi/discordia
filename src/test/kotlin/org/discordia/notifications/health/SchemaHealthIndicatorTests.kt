package org.discordia.notifications.health

import java.sql.Connection
import java.sql.PreparedStatement
import java.sql.ResultSet
import java.sql.SQLException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.sql.DataSource
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import org.discordia.notifications.config.DatabaseProperties
import org.junit.jupiter.api.Test
import org.mockito.ArgumentMatchers.anyString
import org.mockito.BDDMockito.given
import org.mockito.Mockito.mock
import org.mockito.Mockito.timeout
import org.mockito.Mockito.verify
import org.springframework.boot.health.contributor.Status

class SchemaHealthIndicatorTests {

    @Test
    fun reportsDownWhenTheSchemaIsMissing() {
        val dataSource = mock(DataSource::class.java)
        val connection = mock(Connection::class.java)
        val statement = mock(PreparedStatement::class.java)
        val result = mock(ResultSet::class.java)
        given(dataSource.connection).willReturn(connection)
        given(connection.prepareStatement(anyString())).willReturn(statement)
        given(statement.executeQuery()).willReturn(result)
        given(result.next()).willReturn(true)
        given(result.getBoolean(1)).willReturn(false)
        given(result.getBoolean(2)).willReturn(false)

        val indicator = SchemaHealthIndicator(dataSource, DatabaseProperties())

        assertEquals(Status.DOWN, indicator.health().status)
        verify(result).close()
        verify(statement).close()
        verify(connection).close()
    }

    @Test
    fun reportsDownWhenPostgresFails() {
        val dataSource = mock(DataSource::class.java)
        given(dataSource.connection).willThrow(SQLException("database unavailable"))

        assertEquals(
            Status.DOWN,
            SchemaHealthIndicator(dataSource, DatabaseProperties()).health().status,
        )
    }

    @Test
    fun recoversAfterAConnectionFailure() {
        val dataSource = mock(DataSource::class.java)
        val connection = mock(Connection::class.java)
        val statement = mock(PreparedStatement::class.java)
        val result = mock(ResultSet::class.java)
        given(dataSource.connection)
            .willThrow(SQLException("temporary failure"))
            .willReturn(connection)
        given(connection.prepareStatement(anyString())).willReturn(statement)
        given(statement.executeQuery()).willReturn(result)
        given(result.next()).willReturn(true)
        given(result.getBoolean(1)).willReturn(true)
        given(result.getBoolean(2)).willReturn(true)
        given(result.getBoolean(3)).willReturn(true)
        given(result.getBoolean(4)).willReturn(true)
        given(result.getBoolean(5)).willReturn(true)
        given(result.getBoolean(6)).willReturn(true)
        given(result.getBoolean(7)).willReturn(true)
        given(result.getBoolean(8)).willReturn(true)

        val indicator = SchemaHealthIndicator(dataSource, DatabaseProperties())

        assertEquals(Status.DOWN, indicator.health().status)
        assertEquals(Status.UP, indicator.health().status)
        verify(result).close()
        verify(statement).close()
        verify(connection).close()
    }

    @Test
    fun closesPostgresResourcesWhenAQueryProbeIsInterrupted() {
        val dataSource = mock(DataSource::class.java)
        val connection = mock(Connection::class.java)
        val statement = mock(PreparedStatement::class.java)
        val queryStarted = CountDownLatch(1)
        val queryInterrupted = CountDownLatch(1)
        given(dataSource.connection).willReturn(connection)
        given(connection.prepareStatement(anyString())).willReturn(statement)
        given(statement.executeQuery()).willAnswer {
            queryStarted.countDown()
            try {
                CountDownLatch(1).await()
                error("query did not stall")
            } catch (interrupted: InterruptedException) {
                queryInterrupted.countDown()
                throw SQLException("query interrupted", interrupted)
            }
        }

        val indicator =
            SchemaHealthIndicator(
                dataSource,
                DatabaseProperties(connectTimeout = java.time.Duration.ofMillis(50)),
            )
        val executor = Executors.newVirtualThreadPerTaskExecutor()

        try {
            val probe = executor.submit { indicator.health() }
            assertTrue(queryStarted.await(1, TimeUnit.SECONDS))
            probe.cancel(true)
            assertTrue(queryInterrupted.await(1, TimeUnit.SECONDS))
            verify(statement, timeout(1_000)).close()
            verify(connection, timeout(1_000)).close()
        } finally {
            executor.shutdownNow()
            assertTrue(executor.awaitTermination(1, TimeUnit.SECONDS))
        }
    }
}
