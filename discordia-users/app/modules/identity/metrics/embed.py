"""Sign Datadog secure embeds only for currently authorized staff.

The provider credential never leaves Users. The browser receives one short-lived,
single-use signed URL, not a Datadog API key. Datadog owns the resulting iframe
session; signing does not promise instantaneous revocation of an already-open embed.
"""

import hashlib
import hmac
import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import urlencode, urlsplit

from pydantic import BaseModel, SecretStr, model_validator

from app.core.metrics import MetricStaffRequired
from app.integrations.datadog import DatadogSettings


class DisabledEmbed(BaseModel):
    enabled: Literal[False]


class SignedEmbed(BaseModel):
    enabled: Literal[True]
    url: str
    expires_at: datetime


class SecureEmbedSettings(DatadogSettings):
    """Keep intake and optional embed credentials separate in one validated group."""

    embed_base_url: str = ""
    embed_credential: SecretStr = SecretStr("")

    @model_validator(mode="after")
    def validate_embed(self) -> "SecureEmbedSettings":
        """Reject partial setup and credential-bearing/untrusted URL destinations.

        Datadog issues each secure share's base URL on its public-sharing host,
        `p.<site>`, under `/sb/secure-embed/` (for example
        `https://p.datadoghq.com/sb/secure-embed/<share id>`). Only that shape for
        the configured `DATADOG_SITE` is accepted, so a misconfigured value cannot
        make Users sign login URLs for another origin. Signed query parameters are
        appended by `create_embed`; a base URL that already carries a query,
        fragment, or userinfo is rejected because it could leak or override them.
        """
        configured = bool(self.embed_base_url)
        if configured != bool(self.embed_credential.get_secret_value()):
            raise ValueError("Configure both Datadog embed settings or leave both blank")
        if configured and self.local_emulator_enabled:
            if self.embed_base_url != "http://127.0.0.1:18007/dash/local":
                raise ValueError("Use the fixed loopback URL for the local Datadog emulator")
        elif configured:
            parsed = urlsplit(self.embed_base_url)
            if (
                parsed.scheme != "https"
                or parsed.hostname != f"p.{self.site}"
                or parsed.username
                or parsed.password
                or parsed.query
                or parsed.fragment
                or parsed.port not in (None, 443)
                or not parsed.path.startswith("/sb/secure-embed/")
            ):
                raise ValueError("Use the credential-free secure embed base URL for DATADOG_SITE")
        return self


def create_embed(settings: SecureEmbedSettings, is_staff: bool) -> dict:
    """Authorize even when disabled, then sign NONCE|TIMESTAMP with HMAC-SHA256.

    A fresh cryptographic nonce is essential because Datadog consumes each login
    URL once. Provider tokens are valid for 30 minutes. Never log this result,
    cache it, persist it in a browser, or include it in an exception message.
    """
    if not is_staff:
        raise MetricStaffRequired
    if not settings.embed_base_url:
        return {"enabled": False}
    now = datetime.now(UTC)
    timestamp = int(now.timestamp())
    nonce = secrets.token_hex(16)
    token = hmac.new(
        settings.embed_credential.get_secret_value().encode(),
        f"{nonce}|{timestamp}".encode(),
        hashlib.sha256,
    ).hexdigest()
    return {
        "enabled": True,
        "url": settings.embed_base_url
        + "?"
        + urlencode({"token": token, "nonce": nonce, "ts": timestamp}),
        "expires_at": datetime.fromtimestamp(timestamp, UTC) + timedelta(minutes=30),
    }
