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

local function bearer_token()
  local authorization = kong.request.get_header("authorization")
  if type(authorization) ~= "string" then
    return nil
  end
  return authorization:match("^[Bb][Ee][Aa][Rr][Ee][Rr] ([A-Za-z0-9_-]+%.[A-Za-z0-9_-]+%.[A-Za-z0-9_-]+)$")
end

local function reject(status, code, message, authenticate)
  local headers = { ["Cache-Control"] = "no-store" }
  if authenticate then
    headers["WWW-Authenticate"] = "Bearer"
  end
  return kong.response.exit(status, { code = code, message = message }, headers)
end

function SessionAuth:access(conf)
  local token = bearer_token()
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
end

return SessionAuth
