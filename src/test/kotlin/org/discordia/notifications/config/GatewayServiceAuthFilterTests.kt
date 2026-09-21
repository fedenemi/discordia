package org.discordia.notifications.config

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.mock.web.MockFilterChain
import org.springframework.mock.web.MockHttpServletRequest
import org.springframework.mock.web.MockHttpServletResponse

class GatewayServiceAuthFilterTests {
    private val properties =
        GatewayServiceAuthProperties(enabled = true, credential = "gateway-test-credential")
    private val filter = GatewayServiceAuthFilter(properties)

    @Test
    fun `protected routes reject direct requests`() {
        val response = MockHttpServletResponse()

        filter.doFilter(
            MockHttpServletRequest("GET", "/api/v1/notifications"),
            response,
            MockFilterChain(),
        )

        assertEquals(401, response.status)
        assertEquals("no-store", response.getHeader("Cache-Control"))
        assertTrue(response.contentAsString.contains("invalid_gateway"))
    }

    @Test
    fun `protected routes accept the gateway credential`() {
        val request = MockHttpServletRequest("GET", "/api/v1/notifications")
        request.addHeader(properties.headerName, "gateway-test-credential")
        val response = MockHttpServletResponse()
        val chain = MockFilterChain()

        filter.doFilter(request, response, chain)

        assertEquals(200, response.status)
        assertFalse(chain.request == null)
    }

    @Test
    fun `health probes stay public`() {
        val response = MockHttpServletResponse()
        val chain = MockFilterChain()

        filter.doFilter(MockHttpServletRequest("GET", "/readyz"), response, chain)

        assertEquals(200, response.status)
        assertFalse(chain.request == null)
    }
}
