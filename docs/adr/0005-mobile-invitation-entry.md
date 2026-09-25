# Mobile invitation entry

Status: accepted for DIS-129.

## Decision

Servers still emits one HTTPS landing link for Web. That page offers an explicit `discordia://invite#token=…` Android handoff. Android already owns the `discordia` scheme; this avoids adding verified Android App Links and domain configuration for this issue. The browser does not launch the app automatically.

Expo Router receives the native fragment, copies the bearer to process memory, clears the cached initial URL, and replaces the visible route. The bearer survives a same-process login or registration, then binds to that Users login. Logout, a different login, cancellation, success, or process restart discards it. It is never stored in SecureStore or sent as a URL to Gateway.

Mobile reuses the shared DIS-128 redemption adapter. It asks for confirmation, sends the bearer in the protected request body, and opens the returned server on either `200` or `201`. The existing detail and list screens reload Servers data. An unavailable invitation and a ban share Servers' safe `404`; a lost response is reported as uncertain because membership may already have committed.

Physical Android link acceptance and a live Gateway run remain required before claiming integrated device delivery. No new dependency, schema, or configuration is introduced.
