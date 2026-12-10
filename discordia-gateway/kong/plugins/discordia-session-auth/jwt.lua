-- Verify the immutable access-token contract established by Discordia Users.
--
-- Parsing and claim checks live here rather than in the request handler so the
-- security rules remain readable and independently testable. Public keys are
-- cached per worker after their first use; key rotation therefore changes the
-- declarative key list and restarts Gateway workers.

local cjson = require "cjson.safe"
local base64 = require "ngx.base64"
local openssl_pkey = require "resty.openssl.pkey"

local _M = {}
local key_cache = {}

local UUID_PATTERN = [[^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$]]
local MAX_SAFE_INTEGER = 9007199254740991

local function is_integer(value)
  return type(value) == "number"
    and value >= -MAX_SAFE_INTEGER
    and value <= MAX_SAFE_INTEGER
    and value % 1 == 0
end

local function is_uuid(value)
  return type(value) == "string" and ngx.re.match(value, UUID_PATTERN, "jo") ~= nil
end

local function decode_json_segment(segment)
  local decoded = base64.decode_base64url(segment)
  if not decoded then
    return nil
  end

  local value = cjson.decode(decoded)
  if type(value) ~= "table" then
    return nil
  end
  return value
end

local function configured_key(conf, kid)
  local match
  for _, candidate in ipairs(conf.public_keys) do
    if candidate.kid == kid then
      if match then
        return nil, "duplicate configured key id"
      end
      match = candidate
    end
  end
  return match
end

local function read_public_key(key_config)
  local cache_key = key_config.kid .. "\0" .. key_config.path
  if key_cache[cache_key] then
    return key_cache[cache_key]
  end

  local file = io.open(key_config.path, "r")
  if not file then
    return nil, "public key file is unavailable"
  end
  local pem = file:read("*a")
  file:close()

  local key, err = openssl_pkey.new(pem)
  if not key then
    return nil, "public key is invalid: " .. tostring(err)
  end
  key_cache[cache_key] = key
  return key
end

local function claims_are_valid(claims, conf, now)
  if claims.iss ~= conf.issuer or claims.aud ~= conf.audience then
    return false
  end
  if not is_uuid(claims.sub) or not is_uuid(claims.sid) then
    return false
  end
  if not is_integer(claims.sv) or claims.sv < 1 then
    return false
  end
  if not is_integer(claims.iat) or not is_integer(claims.nbf) or not is_integer(claims.exp) then
    return false
  end
  if claims.exp <= claims.iat or claims.nbf > claims.exp then
    return false
  end
  if claims.exp - claims.iat > conf.maximum_lifetime_seconds then
    return false
  end

  local tolerance = conf.clock_tolerance_seconds
  if claims.iat > now + tolerance or claims.nbf > now + tolerance then
    return false
  end
  return claims.exp + tolerance > now
end

function _M.verify(token, conf, now)
  if type(token) ~= "string" or #token > conf.maximum_token_length then
    return nil, "invalid"
  end

  local header_segment, payload_segment, signature_segment = token:match(
    "^([A-Za-z0-9_-]+)%.([A-Za-z0-9_-]+)%.([A-Za-z0-9_-]+)$"
  )
  if not header_segment then
    return nil, "invalid"
  end

  local header = decode_json_segment(header_segment)
  local claims = decode_json_segment(payload_segment)
  if not header or not claims or header.alg ~= "RS256" or type(header.kid) ~= "string" then
    return nil, "invalid"
  end
  if header.typ ~= nil and header.typ ~= "JWT" then
    return nil, "invalid"
  end

  local key_config, key_config_error = configured_key(conf, header.kid)
  if key_config_error then
    return nil, "unavailable", key_config_error
  end
  if not key_config then
    return nil, "invalid"
  end
  local public_key, key_error = read_public_key(key_config)
  if not public_key then
    return nil, "unavailable", key_error
  end

  local signature = base64.decode_base64url(signature_segment)
  if not signature then
    return nil, "invalid"
  end
  local verification_call_ok, verified, verification_error = pcall(
    public_key.verify,
    public_key,
    signature,
    header_segment .. "." .. payload_segment,
    "sha256"
  )
  if not verification_call_ok
    or verification_error
    or not verified
    or not claims_are_valid(claims, conf, now)
  then
    return nil, "invalid"
  end
  return claims
end

return _M
