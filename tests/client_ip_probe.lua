-- Send one login-shaped request from inside the gateway container, so the TCP peer
-- is the loopback address exactly as it is behind Render's in-instance proxy, and
-- print "<status> <remaining requests in this client's rate-limit bucket>".
-- The Kong image ships no curl; resty and lua-resty-http are part of it.
local http = require "resty.http"

local client = http.new()
client:set_timeout(10000)
local response, err = client:request_uri("http://127.0.0.1:8000/api/v1/users/sessions", {
  method = "POST",
  body = "{}",
  headers = {
    ["Content-Type"] = "application/json",
    ["X-Forwarded-For"] = arg[1],
  },
})
if not response then
  io.stderr:write("probe request failed: ", tostring(err), "\n")
  os.exit(1)
end
print(response.status .. " " .. tostring(response.headers["RateLimit-Remaining"]))
