-- Exercise request policy, safe failures, and trusted-header replacement.

local jwt_result
local jwt_status
local identity_result
local identity_status
local request_method
local request_path
local authorization
local cleared
local injected
local exited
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
    get_header = function() return authorization end,
  },
  service = {
    request = {
      clear_header = function(name)
        cleared[name] = true
        if name == "Authorization" then
          authorization = nil
        end
      end,
      set_header = function(name, value) injected[name] = value end,
    },
  },
  response = {
    exit = function(status, body, headers)
      exited = { status = status, body = body, headers = headers }
      return exited
    end,
  },
})

local handler = require "kong.plugins.discordia-session-auth.handler"
local conf = {
  service_auth_header = "X-Discordia-Gateway-Authorization",
  public_routes = {
    { method = "POST", path = "/api/v1/users" },
    { method = "POST", path = "/api/v1/users/sessions" },
    { method = "POST", path = "/api/v1/users/password-recovery-requests" },
    { method = "POST", path = "/api/v1/users/password-resets" },
  },
}

local function reset(method, path)
  request_method = method
  request_path = path
  authorization = "Bearer header.payload.signature"
  cleared = {}
  injected = {}
  exited = nil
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

print("handler_spec: ok")
