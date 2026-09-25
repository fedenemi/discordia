-- Enforce Discordia's authentication boundary before proxying protected requests.

local jwt = require "kong.plugins.discordia-session-auth.jwt"
local session_validator = require "kong.plugins.discordia-session-auth.session_validator"

local SessionAuth = {
  VERSION = "1.0.0",
  -- Run after the bundled IP rate limiter (priority 910) to bound auth work.
  PRIORITY = 900,
}

local IDENTITY_HEADERS = {
  "X-Discordia-User-Id",
  "X-Discordia-Session-Id",
  "X-Discordia-Security-Version",
  "X-Discordia-Is-Staff",
}

local BROWSER_WEBSOCKET_PROTOCOL = "discordia.auth.v1"

local function clear_untrusted_identity()
  for _, name in ipairs(IDENTITY_HEADERS) do
    kong.service.request.clear_header(name)
  end
end

local function replace_backend_credential(conf)
  kong.service.request.clear_header(conf.service_auth_header)
  local credential = os.getenv("DISCORDIA_BACKEND_SERVICE_CREDENTIAL")
  if credential and credential ~= "" then
    kong.service.request.set_header(conf.service_auth_header, credential)
  end
end

local function is_public_request(conf)
  if kong.request.get_method() == "OPTIONS" then
    return true
  end
  local method = kong.request.get_method()
  local path = kong.request.get_path()
  for _, route in ipairs(conf.public_routes) do
    if route.method == method and route.path == path then
      return true
    end
  end
  return false
end

local function bearer_token(authorization)
  if type(authorization) ~= "string" then
    return nil
  end
  return authorization:match("^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9_-]+%.[A-Za-z0-9_-]+%.[A-Za-z0-9_-]+)$")
end

local function browser_websocket_token(protocols, maximum_token_length)
  if type(protocols) ~= "string" or #protocols > maximum_token_length + 48 then
    return nil
  end
  return protocols:match("^discordia%.auth%.v1, ?discordia%.jwt%.([A-Za-z0-9_-]+%.[A-Za-z0-9_-]+%.[A-Za-z0-9_-]+)$")
end

local function reject(status, code, message, authenticate)
  local headers = { ["Cache-Control"] = "no-store" }
  if authenticate then
    headers["WWW-Authenticate"] = "Bearer"
  end
  return kong.response.exit(status, { code = code, message = message }, headers)
end

function SessionAuth:access(conf)
  local authorization = kong.request.get_header("authorization")
  local token = bearer_token(authorization)
  local browser_websocket = false
  if kong.request.get_method() == "GET" and kong.request.get_path() == "/ws" then
    local protocols = kong.request.get_header("sec-websocket-protocol")
    kong.service.request.clear_header("Sec-WebSocket-Protocol")
    if protocols ~= nil then
      -- Only one explicit credential source is accepted. Never proxy the JWT
      -- disguised as a subprotocol to Communications or echo it to the client.
      token = authorization == nil and browser_websocket_token(protocols, conf.maximum_token_length) or nil
      browser_websocket = token ~= nil
    end
  end
  clear_untrusted_identity()
  kong.service.request.clear_header("Authorization")
  replace_backend_credential(conf)
  if is_public_request(conf) then
    return
  end

  local claims, token_status = jwt.verify(token, conf, ngx.time())
  if not claims then
    if token_status == "unavailable" then
      return reject(503, "session_validation_unavailable", "Authentication service is unavailable.")
    end
    return reject(401, "invalid_session", "Session is invalid or expired.", true)
  end

  local identity, session_status = session_validator.validate(claims, conf)
  if not identity then
    if session_status == "invalid" then
      return reject(401, "invalid_session", "Session is invalid or expired.", true)
    end
    return reject(503, "session_validation_unavailable", "Authentication service is unavailable.")
  end

  kong.service.request.set_header("X-Discordia-User-Id", identity.user_id)
  kong.service.request.set_header("X-Discordia-Session-Id", identity.session_id)
  kong.service.request.set_header("X-Discordia-Security-Version", tostring(identity.security_version))
  kong.service.request.set_header("X-Discordia-Is-Staff", tostring(identity.is_staff))
  kong.ctx.plugin.browser_websocket = browser_websocket
end

function SessionAuth:header_filter()
  if kong.ctx.plugin.browser_websocket and kong.response.get_status() == 101 then
    -- WHATWG requires a requested, non-secret protocol in the 101 response.
    kong.response.set_header("Sec-WebSocket-Protocol", BROWSER_WEBSOCKET_PROTOCOL)
  end
end

return SessionAuth
