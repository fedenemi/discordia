-- Resolve verified JWT claims to authoritative current Users-owned identity.

local cjson = require "cjson.safe"
local http = require "resty.http"

local _M = {}

local EXPECTED_FIELDS = {
  user_id = true,
  session_id = true,
  security_version = true,
  is_staff = true,
}

local function has_exact_fields(value)
  local count = 0
  for name in pairs(value) do
    if not EXPECTED_FIELDS[name] then
      return false
    end
    count = count + 1
  end
  return count == 4
end

local function response_matches_claims(identity, claims)
  return type(identity) == "table"
    and has_exact_fields(identity)
    and identity.user_id == claims.sub
    and identity.session_id == claims.sid
    and identity.security_version == claims.sv
    and type(identity.is_staff) == "boolean"
end

local function read_bounded_body(response, maximum_bytes)
  if not response.body_reader then
    return ""
  end
  local chunks = {}
  local length = 0
  while true do
    local chunk, read_error = response.body_reader()
    if read_error then
      return nil
    end
    if not chunk then
      return table.concat(chunks)
    end
    length = length + #chunk
    if length > maximum_bytes then
      return nil
    end
    chunks[#chunks + 1] = chunk
  end
end

local function request_validation(claims, conf)
  local client = http.new()
  client:set_timeout(conf.session_validation_timeout_ms)
  local parsed_url = client:parse_uri(conf.session_validation_url, false)
  if not parsed_url then
    return nil
  end
  local scheme, host, port, path, query = unpack(parsed_url)
  if query then
    path = path .. "?" .. query
  end
  local connect_options = { scheme = scheme, host = host, port = port }
  if scheme == "https" then
    connect_options.ssl_server_name = host
  end
  if not client:connect(connect_options) then
    return nil
  end
  local headers = { ["Content-Type"] = "application/json", ["Accept"] = "application/json" }
  local service_credential = os.getenv("DISCORDIA_BACKEND_SERVICE_CREDENTIAL")
  if service_credential and service_credential ~= "" then
    headers[conf.service_auth_header] = service_credential
  end
  local response = client:request({
    method = "POST",
    path = path,
    body = assert(cjson.encode({
      user_id = claims.sub,
      session_id = claims.sid,
      security_version = claims.sv,
    })),
    headers = headers,
  })
  if not response then
    client:close()
    return nil
  end
  local body = read_bounded_body(response, conf.session_validation_max_response_bytes)
  if not body then
    client:close()
    return nil
  end
  client:set_keepalive()
  response.body = body
  return response
end

function _M.validate(claims, conf)
  local response = request_validation(claims, conf)
  if not response then
    return nil, "unavailable"
  end
  if response.status == 401 then
    return nil, "invalid"
  end
  if response.status ~= 200 then
    return nil, "unavailable"
  end

  local identity = cjson.decode(response.body)
  if not response_matches_claims(identity, claims) then
    return nil, "unavailable"
  end
  return identity
end

return _M
