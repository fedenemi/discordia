-- Exercise every security-significant branch of the Discordia JWT verifier.

local cjson = require "cjson.safe"
local base64 = require "ngx.base64"
local openssl_pkey = require "resty.openssl.pkey"
local verifier = require "kong.plugins.discordia-session-auth.jwt"

local private_key_path, public_key_path = arg[1], arg[2]

local function read(path)
  local file = assert(io.open(path, "r"))
  local value = file:read("*a")
  file:close()
  return value
end

local signing_key = assert(openssl_pkey.new(read(private_key_path)))
local now = 2000000000
local conf = {
  issuer = "discordia-users",
  audience = "discordia-api",
  clock_tolerance_seconds = 30,
  maximum_lifetime_seconds = 900,
  maximum_token_length = 4096,
  public_keys = {
    { kid = "test-key", path = public_key_path },
  },
}

local valid_header = { alg = "RS256", kid = "test-key", typ = "JWT" }
local valid_claims = {
  iss = "discordia-users",
  aud = "discordia-api",
  sub = "00000000-0000-4000-8000-000000000001",
  sid = "00000000-0000-4000-8000-000000000002",
  sv = 3,
  iat = now - 60,
  nbf = now - 60,
  exp = now + 600,
}

local function copy(value)
  local result = {}
  for key, item in pairs(value) do
    result[key] = item
  end
  return result
end

local function token(header, claims)
  local encoded_header = base64.encode_base64url(assert(cjson.encode(header)))
  local encoded_claims = base64.encode_base64url(assert(cjson.encode(claims)))
  local message = encoded_header .. "." .. encoded_claims
  local signature = assert(signing_key:sign(message, "sha256"))
  return message .. "." .. base64.encode_base64url(signature)
end

local function expect_valid(name, header, claims)
  local verified, status = verifier.verify(token(header, claims), conf, now)
  assert(verified, name .. " should be valid, got " .. tostring(status))
end

local function expect_invalid(name, header, claims)
  local verified, status = verifier.verify(token(header, claims), conf, now)
  assert(verified == nil and status == "invalid", name .. " should be invalid")
end

expect_valid("complete contract", valid_header, valid_claims)

local optional_typ = copy(valid_header)
optional_typ.typ = nil
expect_valid("omitted optional typ", optional_typ, valid_claims)

for name, mutation in pairs({
  ["wrong algorithm"] = function(header) header.alg = "HS256" end,
  ["missing kid"] = function(header) header.kid = nil end,
  ["unknown kid"] = function(header) header.kid = "unknown" end,
  ["wrong typ"] = function(header) header.typ = "JWE" end,
}) do
  local header = copy(valid_header)
  mutation(header)
  expect_invalid(name, header, valid_claims)
end

for name, mutation in pairs({
  ["wrong issuer"] = function(claims) claims.iss = "someone-else" end,
  ["wrong audience"] = function(claims) claims.aud = "another-api" end,
  ["audience array"] = function(claims) claims.aud = { "discordia-api" } end,
  ["malformed user id"] = function(claims) claims.sub = "not-a-uuid" end,
  ["malformed session id"] = function(claims) claims.sid = "not-a-uuid" end,
  ["boolean security version"] = function(claims) claims.sv = true end,
  ["string security version"] = function(claims) claims.sv = "3" end,
  ["zero security version"] = function(claims) claims.sv = 0 end,
  ["future issuance"] = function(claims) claims.iat = now + 31 end,
  ["future not-before"] = function(claims) claims.nbf = now + 31 end,
  ["expired beyond tolerance"] = function(claims) claims.exp = now - 30 end,
  ["non-integer expiry"] = function(claims) claims.exp = now + 0.5 end,
  ["inverted lifetime"] = function(claims) claims.exp = claims.iat end,
  ["not-before after expiry"] = function(claims) claims.nbf = claims.exp + 1 end,
  ["lifetime over maximum"] = function(claims) claims.iat = claims.exp - 901 end,
}) do
  local claims = copy(valid_claims)
  mutation(claims)
  expect_invalid(name, valid_header, claims)
end

local forged = token(valid_header, valid_claims)
local signed_parts, signature = forged:match("^(.+%.)([^.]+)$")
signature = (signature:sub(1, 1) == "A" and "B" or "A") .. signature:sub(2)
forged = signed_parts .. signature
local forged_claims, forged_status = verifier.verify(forged, conf, now)
assert(forged_claims == nil and forged_status == "invalid", "forged signature should fail")

for _, malformed in ipairs({ "", "not-a-token", "a.b.c.d", "Bearer a.b.c" }) do
  local claims, status = verifier.verify(malformed, conf, now)
  assert(claims == nil and status == "invalid", "malformed token should fail")
end

local missing_key_conf = copy(conf)
missing_key_conf.public_keys = { { kid = "test-key", path = public_key_path .. ".missing" } }
local claims, status = verifier.verify(token(valid_header, valid_claims), missing_key_conf, now)
assert(claims == nil and status == "unavailable", "missing configured key should be unavailable")

local duplicate_key_conf = copy(conf)
duplicate_key_conf.public_keys = {
  { kid = "test-key", path = public_key_path },
  { kid = "test-key", path = public_key_path },
}
claims, status = verifier.verify(token(valid_header, valid_claims), duplicate_key_conf, now)
assert(claims == nil and status == "unavailable", "duplicate key ids should be unavailable")

print("jwt_spec: ok")
