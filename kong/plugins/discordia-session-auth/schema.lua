local typedefs = require "kong.db.schema.typedefs"

return {
  name = "discordia-session-auth",
  fields = {
    { consumer = typedefs.no_consumer },
    { protocols = typedefs.protocols_http },
    { config = {
      type = "record",
      fields = {
        { issuer = { type = "string", required = true, len_min = 1 } },
        { audience = { type = "string", required = true, len_min = 1 } },
        { clock_tolerance_seconds = {
          type = "integer", required = true, default = 30, between = { 0, 300 },
        } },
        { maximum_lifetime_seconds = {
          type = "integer", required = true, default = 900, between = { 1, 900 },
        } },
        { maximum_token_length = {
          type = "integer", required = true, default = 4096, between = { 512, 8192 },
        } },
        { service_auth_header = {
          type = "string",
          required = true,
          default = "X-Discordia-Gateway-Authorization",
          match = "^[!#$%%&'*+%-.^_`|~0-9A-Za-z]+$",
        } },
        { session_validation_url = { type = "string", required = true, len_min = 1 } },
        { session_validation_timeout_ms = {
          type = "integer", required = true, default = 2000, between = { 100, 5000 },
        } },
        { session_validation_max_response_bytes = {
          type = "integer", required = true, default = 4096, between = { 256, 16384 },
        } },
        { public_keys = {
          type = "array",
          required = true,
          len_min = 1,
          elements = {
            type = "record",
            fields = {
              { kid = { type = "string", required = true, len_min = 1 } },
              { path = { type = "string", required = true, len_min = 1 } },
            },
          },
        } },
        { public_routes = {
          type = "array",
          required = true,
          elements = {
            type = "record",
            fields = {
              { method = {
                type = "string",
                required = true,
                one_of = { "GET", "POST", "PUT", "PATCH", "DELETE" },
              } },
              { path = { type = "string", required = true, len_min = 1 } },
            },
          },
        } },
      },
    } },
  },
}
