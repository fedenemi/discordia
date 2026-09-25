-- Verify Users response handling without making a network request.

local cjson = require "cjson.safe"
local next_response
local next_error
local last_connect_options
local original_getenv = os.getenv
os.getenv = function(name)
  if name == "DISCORDIA_BACKEND_SERVICE_CREDENTIAL" then
    return "gateway-test-credential"
  end
  return original_getenv(name)
end

package.loaded["resty.http"] = {
  new = function()
    return {
      set_timeout = function(_, timeout)
        assert(timeout == 2000)
      end,
      parse_uri = function(_, url)
        local parsed_urls = {
          ["http://users:8000/internal/v1/session-validations"] = {
            "http", "users", 8000, "/internal/v1/session-validations",
          },
          ["https://discordia-users.onrender.com/internal/v1/session-validations"] = {
            "https", "discordia-users.onrender.com", 443, "/internal/v1/session-validations",
          },
        }
        return parsed_urls[url]
      end,
      connect = function(_, options)
        last_connect_options = options
        if next_error then
          return nil, next_error
        end
        return true
      end,
      request = function(_, request)
        assert(request.method == "POST")
        assert(request.path == "/internal/v1/session-validations")
        assert(request.headers["X-Discordia-Gateway-Authorization"] == "gateway-test-credential")
        local body = assert(cjson.decode(request.body))
        assert(body.user_id == "00000000-0000-4000-8000-000000000001")
        assert(body.session_id == "00000000-0000-4000-8000-000000000002")
        assert(body.security_version == 3)
        if not next_response then
          return nil, next_error
        end
        local sent = false
        return {
          status = next_response.status,
          body_reader = function()
            if sent then
              return nil
            end
            sent = true
            return next_response.body
          end,
        }
      end,
      set_keepalive = function() return true end,
      close = function() return true end,
    }
  end,
}

local validator = require "kong.plugins.discordia-session-auth.session_validator"
local claims = {
  sub = "00000000-0000-4000-8000-000000000001",
  sid = "00000000-0000-4000-8000-000000000002",
  sv = 3,
}
local conf = {
  service_auth_header = "X-Discordia-Gateway-Authorization",
  session_validation_url = "http://users:8000/internal/v1/session-validations",
  session_validation_timeout_ms = 2000,
  session_validation_max_response_bytes = 4096,
}

local function set_response(status, body)
  next_error = nil
  next_response = { status = status, body = assert(cjson.encode(body)) }
end

set_response(200, {
  user_id = claims.sub,
  session_id = claims.sid,
  security_version = claims.sv,
  is_staff = false,
})
local identity = assert(validator.validate(claims, conf))
assert(identity.user_id == claims.sub and identity.is_staff == false)
assert(last_connect_options.scheme == "http")
assert(last_connect_options.host == "users")
assert(last_connect_options.ssl_server_name == nil)

set_response(200, {
  user_id = claims.sub,
  session_id = claims.sid,
  security_version = claims.sv,
  is_staff = false,
})
conf.session_validation_url = "https://discordia-users.onrender.com/internal/v1/session-validations"
assert(validator.validate(claims, conf))
assert(last_connect_options.scheme == "https")
assert(last_connect_options.host == "discordia-users.onrender.com")
assert(last_connect_options.ssl_server_name == "discordia-users.onrender.com")
conf.session_validation_url = "http://users:8000/internal/v1/session-validations"

set_response(401, { code = "invalid_session" })
local rejected, status = validator.validate(claims, conf)
assert(rejected == nil and status == "invalid")

for name, response in pairs({
  ["upstream failure"] = { status = 500, body = {} },
  ["malformed JSON"] = { status = 200, raw_body = "not-json" },
  ["mismatched user"] = {
    status = 200,
    body = {
      user_id = "00000000-0000-4000-8000-000000000099",
      session_id = claims.sid,
      security_version = claims.sv,
      is_staff = false,
    },
  },
  ["extra identity field"] = {
    status = 200,
    body = {
      user_id = claims.sub,
      session_id = claims.sid,
      security_version = claims.sv,
      is_staff = false,
      email = "must-not-cross-boundary@example.test",
    },
  },
}) do
  next_error = nil
  next_response = {
    status = response.status,
    body = response.raw_body or assert(cjson.encode(response.body)),
  }
  local value, failure = validator.validate(claims, conf)
  assert(value == nil and failure == "unavailable", name .. " should fail closed")
end

next_response = nil
next_error = "connection refused"
local unavailable, unavailable_status = validator.validate(claims, conf)
assert(unavailable == nil and unavailable_status == "unavailable")

next_error = nil
next_response = { status = 200, body = string.rep("x", 4097) }
local oversized, oversized_status = validator.validate(claims, conf)
assert(oversized == nil and oversized_status == "unavailable")

print("session_validator_spec: ok")
