package org.discordia.notifications

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList

/** One request received by [FakeFcm], with its body decoded as UTF-8. */
internal data class FakeFcmRequest(val path: String, val authorization: String?, val body: String)

/**
 * Loopback stand-in for Google's token endpoint and FCM HTTP v1. Responses are scripted per path so
 * tests can exercise acceptance, provider error codes and token refresh without credentials.
 */
internal class FakeFcm : AutoCloseable {
    val requests = CopyOnWriteArrayList<FakeFcmRequest>()
    val keys: KeyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.genKeyPair()
    private val sendResponses = ArrayDeque<Pair<Int, String>>()
    private var tokenCounter = 0
    private val server =
        HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0).apply {
            createContext("/") { exchange ->
                val body = exchange.requestBody.readAllBytes().decodeToString()
                val path = exchange.requestURI.path
                requests +=
                    FakeFcmRequest(path, exchange.requestHeaders.getFirst("Authorization"), body)
                val (status, response) =
                    if (path == "/token") {
                        synchronized(this@FakeFcm) { tokenCounter += 1 }
                        200 to """{"access_token":"access-$tokenCounter","expires_in":3600}"""
                    } else {
                        synchronized(sendResponses) { sendResponses.removeFirstOrNull() }
                            ?: (200 to """{"name":"projects/test-project/messages/1"}""")
                    }
                val bytes = response.toByteArray()
                exchange.responseHeaders.add("Content-Type", "application/json")
                exchange.sendResponseHeaders(status, bytes.size.toLong())
                exchange.responseBody.use { it.write(bytes) }
            }
            start()
        }

    val baseUrl: String
        get() = "http://127.0.0.1:${server.address.port}"

    /** Base64 service-account JSON whose token URI points at this stub. */
    val serviceAccountBase64: String
        get() {
            val pem =
                "-----BEGIN PRIVATE KEY-----\\n" +
                    Base64.getEncoder().encodeToString(keys.private.encoded) +
                    "\\n-----END PRIVATE KEY-----\\n"
            val json =
                """{"type":"service_account","project_id":"test-project",""" +
                    """"client_email":"push@test-project.iam.gserviceaccount.com",""" +
                    """"private_key":"$pem","token_uri":"$baseUrl/token"}"""
            return Base64.getEncoder().encodeToString(json.toByteArray())
        }

    /** Queues the next FCM send responses; unscripted sends succeed. */
    fun respond(vararg responses: Pair<Int, String>) =
        synchronized(sendResponses) { sendResponses.addAll(responses) }

    fun sends() = requests.filter { it.path.endsWith("/messages:send") }

    override fun close() = server.stop(0)

    companion object {
        fun fcmError(code: String) =
            """{"error":{"code":404,"status":"NOT_FOUND","details":[""" +
                """{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"$code"}]}}"""
    }
}
