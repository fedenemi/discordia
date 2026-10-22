-- Exercise request policy, safe failures, and trusted-header replacement.

local jwt_result
local jwt_status
local identity_result
local identity_status
local request_method
local request_path
local authorization
local protocols
local cleared
local injected
local exited
local response_status
local response_headers
local backend_credential = "gateway-test-credential"

local original_getenv = os.getenv
os.getenv = function(name)
  if name == "DISCORDIA_BACKEND_SERVICE_CREDENTIAL" then
    return backend_credential
  end
  return original_getenv(name)
end

package.loaded["kong.plugins.discordia-session-auth.jwt"] = {
  verify = function(token)
    assert(token == "header.payload.signature" or token == nil)
    if token == nil then return nil, "invalid" end
    return jwt_result, jwt_status
  end,
}
package.loaded["kong.plugins.discordia-session-auth.session_validator"] = {
  validate = function()
    return identity_result, identity_status
  end,
}

rawset(_G, "kong", {
  request = {
    get_method = function() return request_method end,
    get_path = function() return request_path end,
    get_header = function(name)
      if name == "authorization" then return authorization end
      if name == "sec-websocket-protocol" then return protocols end
    end,
  },
  service = {
    request = {
      clear_header = function(name)
        cleared[name] = true
        if name == "Authorization" then
          authorization = nil
        elseif name == "Sec-WebSocket-Protocol" then
          protocols = nil
        end
      end,
      set_header = function(name, value) injected[name] = value end,
    },
  },
  response = {
    get_status = function() return response_status end,
    set_header = function(name, value) response_headers[name] = value end,
    exit = function(status, body, headers)
      exited = { status = status, body = body, headers = headers }
      return exited
    end,
  },
  ctx = { plugin = {} },
})

local handler = require "kong.plugins.discordia-session-auth.handler"
local conf = {
  service_auth_header = "X-Discordia-Gateway-Authorization",
  maximum_token_length = 4096,
  public_routes = {
    { method = "POST", path = "/api/v1/users" },
    { method = "POST", path = "/api/v1/users/sessions" },
    { method = "POST", path = "/api/v1/users/sessions/two-factor" },
    { method = "POST", path = "/api/v1/users/sessions/federated/google" },
    { method = "POST", path = "/api/v1/users/sessions/federated/google/challenges" },

    { method = "POST", path = "/api/v1/users/sessions/pin" },
    { method = "POST", path = "/api/v1/users/password-recovery-requests" },
    { method = "POST", path = "/api/v1/users/password-resets" },
  },
}

local function reset(method, path)
  request_method = method
  request_path = path
  authorization = "Bearer header.payload.signature"
  protocols = nil
  cleared = {}
  injected = {}
  exited = nil
  response_status = 101
  response_headers = {}
  kong.ctx.plugin = {}
  jwt_result = { sub = "user", sid = "session", sv = 3 }
  jwt_status = nil
  identity_result = {
    user_id = "user",
    session_id = "session",
    security_version = 3,
    is_staff = false,
  }
  identity_status = nil
end

local function assert_identity_was_cleared()
  assert(cleared["X-Discordia-User-Id"])
  assert(cleared["X-Discordia-Session-Id"])
  assert(cleared["X-Discordia-Security-Version"])
  assert(cleared["X-Discordia-Is-Staff"])
end

reset("POST", "/api/v1/users/sessions")
handler:access(conf)
assert_identity_was_cleared()
assert(cleared.Authorization)
assert(cleared[conf.service_auth_header])
assert(injected[conf.service_auth_header] == backend_credential)
assert(exited == nil and injected["X-Discordia-User-Id"] == nil)

reset("POST", "/api/v1/users")
handler:access(conf)
assert_identity_was_cleared()
assert(cleared.Authorization)
assert(exited == nil and injected["X-Discordia-User-Id"] == nil)

for _, path in ipairs({
  "/api/v1/users/sessions/federated/google",
  "/api/v1/users/sessions/federated/google/challenges",
}) do
  reset("POST", path)
  authorization = nil
  handler:access(conf)
  assert(exited == nil)
  assert_identity_was_cleared()
  assert(injected[conf.service_auth_header] == backend_credential)
  assert(injected["X-Discordia-User-Id"] == nil)
  reset("GET", path)
  authorization = nil
  handler:access(conf)
  assert(exited.status == 401)
  reset("POST", path .. "/extra")
  authorization = nil
  handler:access(conf)
  assert(exited.status == 401)
end

reset("POST", "/api/v1/users/sessions/pin")
handler:access(conf)
assert_identity_was_cleared()
assert(cleared.Authorization)
assert(cleared[conf.service_auth_header])
assert(injected[conf.service_auth_header] == backend_credential)
assert(exited == nil and injected["X-Discordia-User-Id"] == nil)

reset("GET", "/api/v1/users/sessions/pin")
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("POST", "/api/v1/users/sessions/pin/extra")
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("POST", "/api/v1/users/sessions/two-factor")
handler:access(conf)
assert_identity_was_cleared()
assert(cleared.Authorization)
assert(cleared[conf.service_auth_header])
assert(injected[conf.service_auth_header] == backend_credential)
assert(exited == nil and injected["X-Discordia-User-Id"] == nil)

reset("GET", "/api/v1/users/sessions/two-factor")
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("POST", "/api/v1/users/sessions/two-factor/extra")
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

for _, management_route in ipairs({
  { method = "GET", path = "/api/v1/users/me/two-factor" },
  { method = "POST", path = "/api/v1/users/me/two-factor/totp" },
  { method = "POST", path = "/api/v1/users/me/two-factor/totp/confirmation" },
  { method = "DELETE", path = "/api/v1/users/me/two-factor" },
}) do
  reset(management_route.method, management_route.path)
  authorization = nil
  jwt_result = nil
  jwt_status = "invalid"
  handler:access(conf)
  assert(exited.status == 401 and exited.body.code == "invalid_session")
end

reset("GET", "/api/v1/users/me/two-factor")
handler:access(conf)
assert(exited == nil)
assert(injected["X-Discordia-User-Id"] == "user")
assert(injected[conf.service_auth_header] == backend_credential)

reset("POST", "/api/v1/users/password-recovery-requests")
handler:access(conf)
assert_identity_was_cleared()
assert(cleared.Authorization)
assert(cleared[conf.service_auth_header])
assert(injected[conf.service_auth_header] == backend_credential)
assert(exited == nil and injected["X-Discordia-User-Id"] == nil)

reset("POST", "/api/v1/users/password-resets")
handler:access(conf)
assert_identity_was_cleared()
assert(cleared.Authorization)
assert(cleared[conf.service_auth_header])
assert(injected[conf.service_auth_header] == backend_credential)
assert(exited == nil and injected["X-Discordia-User-Id"] == nil)

reset("GET", "/api/v1/users/password-recovery-requests")
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("POST", "/api/v1/users/password-recovery-requests/extra")
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("OPTIONS", "/api/v1/servers")
handler:access(conf)
assert_identity_was_cleared()
assert(cleared.Authorization)
assert(exited == nil)

reset("GET", "/api/v1/servers")
handler:access(conf)
assert(cleared.Authorization)
assert(injected["X-Discordia-User-Id"] == "user")
assert(injected["X-Discordia-Session-Id"] == "session")
assert(injected["X-Discordia-Security-Version"] == "3")
assert(injected["X-Discordia-Is-Staff"] == "false")

reset("GET", "/api/v1/servers")
authorization = nil
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("GET", "/api/v1/servers")
authorization = "Basic not-supported"
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("GET", "/api/v1/servers")
jwt_result = nil
jwt_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")
assert(exited.headers["WWW-Authenticate"] == "Bearer")

reset("GET", "/api/v1/servers")
jwt_result = nil
jwt_status = "unavailable"
handler:access(conf)
assert(exited.status == 503 and exited.body.code == "session_validation_unavailable")

reset("GET", "/api/v1/servers")
identity_result = nil
identity_status = "invalid"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("GET", "/api/v1/servers")
identity_result = nil
identity_status = "unavailable"
handler:access(conf)
assert(exited.status == 503 and exited.body.code == "session_validation_unavailable")

reset("GET", "/ws")
authorization = nil
protocols = "discordia.auth.v1, discordia.jwt.header.payload.signature"
handler:access(conf)
assert(exited == nil and cleared["Sec-WebSocket-Protocol"])
assert(injected["X-Discordia-User-Id"] == "user")
handler:header_filter()
assert(response_headers["Sec-WebSocket-Protocol"] == "discordia.auth.v1")

reset("GET", "/ws")
authorization = nil
protocols = "discordia.auth.v1, discordia.jwt.header.payload.signature"
handler:access(conf)
response_status = 403
handler:header_filter()
assert(response_headers["Sec-WebSocket-Protocol"] == nil)

reset("GET", "/ws")
protocols = "discordia.auth.v1, discordia.jwt.header.payload.signature"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("GET", "/ws")
authorization = nil
protocols = "discordia.jwt.header.payload.signature"
handler:access(conf)
assert(exited.status == 401 and exited.body.code == "invalid_session")

reset("GET", "/ws")
protocols = nil
handler:access(conf)
assert(exited == nil and cleared["Sec-WebSocket-Protocol"])
handler:header_filter()
assert(response_headers["Sec-WebSocket-Protocol"] == nil)

print("handler_spec: ok")
