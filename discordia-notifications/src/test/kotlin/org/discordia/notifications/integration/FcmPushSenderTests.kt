package org.discordia.notifications.integration

import java.net.URI
import java.net.URLDecoder
import java.net.http.HttpClient
import java.nio.charset.StandardCharsets
import java.security.Signature
import java.time.Duration
import java.util.Base64
import java.util.UUID
import kotlin.test.*
import org.discordia.notifications.FakeFcm
import org.discordia.notifications.application.PushKind
import org.discordia.notifications.application.PushNotice
import org.discordia.notifications.application.PushPlatform
import org.discordia.notifications.application.PushSendResult
import org.discordia.notifications.config.PushProperties
import org.discordia.notifications.contract.PrivateCallRingOutcome
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import tools.jackson.databind.json.JsonMapper

/** Exercises the real HTTP adapter against a loopback FCM and OAuth stub. */
class FcmPushSenderTests {
    private val fcm = FakeFcm()
    private val mapper = JsonMapper.builder().build()

    @AfterEach fun close() = fcm.close()

    @Test
    fun mintsASignedJwtBearerAssertionAndReusesTheAccessToken() {
        val sender = sender()
        assertEquals(PushSendResult.SENT, sender.send(notice(PushPlatform.ANDROID)))
        assertEquals(PushSendResult.SENT, sender.send(notice(PushPlatform.ANDROID)))
        val tokenRequests = fcm.requests.filter { it.path == "/token" }
        assertEquals(1, tokenRequests.size)
        val form =
            tokenRequests.single().body.split("&").associate {
                val (key, value) = it.split("=", limit = 2)
                key to URLDecoder.decode(value, StandardCharsets.UTF_8)
            }
        assertEquals("urn:ietf:params:oauth:grant-type:jwt-bearer", form["grant_type"])
        val (header, claims, signature) = form.getValue("assertion").split(".")
        val verifier =
            Signature.getInstance("SHA256withRSA").apply {
                initVerify(fcm.keys.public)
                update("$header.$claims".toByteArray())
            }
        assertTrue(verifier.verify(Base64.getUrlDecoder().decode(signature)))
        val decoded = mapper.readTree(Base64.getUrlDecoder().decode(claims))
        assertEquals(
            "https://www.googleapis.com/auth/firebase.messaging",
            decoded["scope"].asString(),
        )
        assertEquals("${fcm.baseUrl}/token", decoded["aud"].asString())
        assertEquals("push@test-project.iam.gserviceaccount.com", decoded["iss"].asString())
        assertEquals(3600, decoded["exp"].asLong() - decoded["iat"].asLong())
        fcm.sends().forEach { assertEquals("Bearer access-1", it.authorization) }
        assertEquals("/v1/projects/test-project/messages:send", fcm.sends().first().path)
    }

    @Test
    fun androidUsesSystemNotificationsAndWebUsesDataOnlyContentFreeMessages() {
        val sender = sender()
        sender.send(notice(PushPlatform.ANDROID))
        sender.send(notice(PushPlatform.WEB, PushKind.DIRECT_MESSAGE))
        val (android, web) = fcm.sends().map { mapper.readTree(it.body)["message"] }
        assertEquals("android-token", android["token"].asString())
        assertEquals("Nueva mención", android["notification"]["body"].asString())
        assertEquals(
            "discordia-activity",
            android["android"]["notification"]["channel_id"].asString(),
        )
        assertEquals(MESSAGE.toString(), android["android"]["notification"]["tag"].asString())
        assertEquals("HIGH", android["android"]["priority"].asString())
        assertEquals(
            mapOf(
                "type" to "mention",
                "message_id" to MESSAGE.toString(),
                "server_id" to SERVER.toString(),
                "channel_id" to CHANNEL.toString(),
            ),
            android["data"].properties().associate { it.key to it.value.asString() },
        )
        assertNull(web["notification"])
        assertEquals("600", web["webpush"]["headers"]["TTL"].asString())
        assertEquals(
            mapOf(
                "type" to "direct_message",
                "message_id" to MESSAGE.toString(),
                "conversation_id" to CONVERSATION.toString(),
                "author_id" to AUTHOR.toString(),
                "title" to "Discordia",
                "body" to "Nuevo mensaje directo",
            ),
            web["data"].properties().associate { it.key to it.value.asString() },
        )
    }

    @Test
    fun aRingingCallRingsOnItsOwnChannelAndItsEndedNoticeReplacesItQuietly() {
        val sender = sender()
        sender.send(call(PushPlatform.ANDROID, PushKind.CALL))
        sender.send(
            call(PushPlatform.ANDROID, PushKind.CALL_ENDED, PrivateCallRingOutcome.NO_ANSWER)
        )
        sender.send(
            call(PushPlatform.ANDROID, PushKind.CALL_ENDED, PrivateCallRingOutcome.ANSWERED)
        )
        sender.send(call(PushPlatform.WEB, PushKind.CALL))
        sender.send(call(PushPlatform.WEB, PushKind.CALL_ENDED, PrivateCallRingOutcome.CANCELLED))
        val (ring, missed, handled, webRing, webEnded) =
            fcm.sends().map { mapper.readTree(it.body)["message"] }
        val ids =
            mapOf(
                "call_id" to MESSAGE.toString(),
                "conversation_id" to CONVERSATION.toString(),
                "caller_id" to AUTHOR.toString(),
            )

        assertEquals("Llamada entrante", ring["notification"]["body"].asString())
        assertEquals("discordia-calls", ring["android"]["notification"]["channel_id"].asString())
        assertEquals(MESSAGE.toString(), ring["android"]["notification"]["tag"].asString())
        assertEquals("30s", ring["android"]["ttl"].asString())
        assertEquals("HIGH", ring["android"]["priority"].asString())
        assertEquals(mapOf("type" to "call") + ids, strings(ring["data"]))

        listOf(missed to "Llamada perdida", handled to "Llamada finalizada").forEach { (it, text) ->
            assertEquals(text, it["notification"]["body"].asString())
            assertEquals(
                "discordia-call-status",
                it["android"]["notification"]["channel_id"].asString(),
            )
            assertEquals(MESSAGE.toString(), it["android"]["notification"]["tag"].asString())
            assertEquals("600s", it["android"]["ttl"].asString())
        }
        assertEquals(
            mapOf("type" to "call_ended") + ids + ("outcome" to "no_answer"),
            strings(missed["data"]),
        )

        assertNull(webRing["notification"])
        assertEquals("30", webRing["webpush"]["headers"]["TTL"].asString())
        assertEquals(
            mapOf("type" to "call") +
                ids +
                mapOf("title" to "Discordia", "body" to "Llamada entrante"),
            strings(webRing["data"]),
        )
        assertEquals("600", webEnded["webpush"]["headers"]["TTL"].asString())
        assertEquals("cancelled", webEnded["data"]["outcome"].asString())
        assertEquals("Llamada perdida", webEnded["data"]["body"].asString())
    }

    @Test
    fun onlyDocumentedFcmTokenErrorsInvalidateTheRegistration() {
        val sender = sender()
        fcm.respond(
            404 to FakeFcm.fcmError("UNREGISTERED"),
            400 to FakeFcm.fcmError("INVALID_ARGUMENT"),
            403 to FakeFcm.fcmError("SENDER_ID_MISMATCH"),
            404 to """{"error":{"code":404,"status":"NOT_FOUND"}}""",
            429 to FakeFcm.fcmError("QUOTA_EXCEEDED"),
            503 to "not json",
        )
        val results = (1..6).map { sender.send(notice(PushPlatform.WEB)) }
        assertEquals(
            List(3) { PushSendResult.INVALID_TOKEN } + List(3) { PushSendResult.RETRYABLE },
            results,
        )
    }

    @Test
    fun unauthorizedResponsesDropTheCachedAccessToken() {
        val sender = sender()
        fcm.respond(401 to FakeFcm.fcmError("THIRD_PARTY_AUTH_ERROR"))
        assertEquals(PushSendResult.RETRYABLE, sender.send(notice(PushPlatform.ANDROID)))
        assertEquals(PushSendResult.SENT, sender.send(notice(PushPlatform.ANDROID)))
        assertEquals(2, fcm.requests.count { it.path == "/token" })
        assertEquals("Bearer access-2", fcm.sends().last().authorization)
    }

    @Test
    fun unreachableProvidersAreRetryable() {
        val account = FcmServiceAccount.parse(fcm.serviceAccountBase64)
        fcm.close()
        val sender = sender(account)
        assertEquals(PushSendResult.RETRYABLE, sender.send(notice(PushPlatform.ANDROID)))
    }

    @Test
    fun credentialsAreValidatedWithoutEchoingSecrets() {
        assertTrue(
            PushProperties(enabled = true, serviceAccountBase64 = fcm.serviceAccountBase64)
                .hasValidServiceAccount()
        )
        listOf("", "not-base64", Base64.getEncoder().encodeToString("{}".toByteArray())).forEach {
            val failure = assertFailsWith<IllegalArgumentException> { FcmServiceAccount.parse(it) }
            assertFalse(failure.message.orEmpty().contains("PRIVATE"))
        }
        assertFalse(PushProperties(enabled = true).hasValidServiceAccount())
        assertTrue(PushProperties(enabled = false).hasValidServiceAccount())
        assertFalse(
            PushProperties(enabled = true, fcmBaseUrl = "http://fcm.example").hasValidFcmBaseUrl()
        )
        val account = FcmServiceAccount.parse(fcm.serviceAccountBase64)
        assertEquals("FcmServiceAccount(projectId=test-project)", account.toString())
        assertFalse(
            PushProperties(enabled = true, serviceAccountBase64 = "secret")
                .toString()
                .contains("secret")
        )
    }

    private fun sender(
        account: FcmServiceAccount = FcmServiceAccount.parse(fcm.serviceAccountBase64)
    ): FcmPushSender {
        val client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(1)).build()
        val timeout = Duration.ofSeconds(2)
        return FcmPushSender(
            account,
            FcmAccessTokens(account, client, mapper, timeout),
            client,
            mapper,
            URI(fcm.baseUrl),
            timeout,
        )
    }

    private fun notice(platform: PushPlatform, kind: PushKind = PushKind.MENTION) =
        PushNotice(
            installationId = UUID.randomUUID(),
            messageId = MESSAGE,
            platform = platform,
            token = "${platform.wire}-token",
            kind = kind,
            serverId = SERVER.takeIf { kind == PushKind.MENTION },
            channelId = CHANNEL.takeIf { kind == PushKind.MENTION },
            conversationId = CONVERSATION.takeIf { kind == PushKind.DIRECT_MESSAGE },
            authorId = AUTHOR.takeIf { kind == PushKind.DIRECT_MESSAGE },
        )

    private fun call(
        platform: PushPlatform,
        kind: PushKind,
        outcome: PrivateCallRingOutcome? = null,
    ) =
        PushNotice(
            installationId = UUID.randomUUID(),
            messageId = MESSAGE,
            platform = platform,
            token = "${platform.wire}-token",
            kind = kind,
            conversationId = CONVERSATION,
            authorId = AUTHOR,
            callOutcome = outcome,
        )

    private fun strings(node: tools.jackson.databind.JsonNode) =
        node.properties().associate { it.key to it.value.asString() }

    private companion object {
        val MESSAGE: UUID = UUID.fromString("78000000-0000-4000-8000-000000000003")
        val SERVER: UUID = UUID.fromString("78000000-0000-4000-8000-000000000010")
        val CHANNEL: UUID = UUID.fromString("78000000-0000-4000-8000-000000000011")
        val CONVERSATION: UUID = UUID.fromString("78000000-0000-4000-8000-000000000002")
        val AUTHOR: UUID = UUID.fromString("78000000-0000-4000-8000-000000000004")
    }
}
