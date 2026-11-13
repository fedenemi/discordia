"""Verify the provider's signing contract without a live Datadog account."""

import hashlib
import hmac
from datetime import datetime
from urllib.parse import parse_qs, urlsplit

import pytest
from pydantic import ValidationError

from app.core.metrics import MetricStaffRequired
from app.modules.identity.metrics.embed import SecureEmbedSettings, create_embed


def test_embed_is_staff_only_even_when_disabled():
    settings = SecureEmbedSettings(_env_file=None)
    assert create_embed(settings, True) == {"enabled": False}
    with pytest.raises(MetricStaffRequired):
        create_embed(settings, False)


def test_fresh_tokens_follow_datadog_hmac_and_expiry_contract():
    settings = SecureEmbedSettings(
        embed_base_url="https://p.datadoghq.com/sb/secure-embed/test-dashboard",
        embed_credential="test-only-signing-credential",
    )
    first, second = create_embed(settings, True), create_embed(settings, True)
    query = parse_qs(urlsplit(first["url"]).query)
    nonce, timestamp = query["nonce"][0], query["ts"][0]
    assert (
        query["token"][0]
        == hmac.new(
            b"test-only-signing-credential", f"{nonce}|{timestamp}".encode(), hashlib.sha256
        ).hexdigest()
    )
    assert isinstance(first["expires_at"], datetime)
    assert first["expires_at"].timestamp() == int(timestamp) + 1800
    assert first["url"] != second["url"]
    assert "test-only-signing-credential" not in first["url"]


@pytest.mark.parametrize(
    ("site", "base_url"),
    [
        ("datadoghq.com", "https://p.datadoghq.com/sb/secure-embed/one"),
        ("datadoghq.eu", "https://p.datadoghq.eu/sb/secure-embed/one"),
        ("us3.datadoghq.com", "https://p.us3.datadoghq.com/sb/secure-embed/one"),
    ],
)
def test_secure_embed_base_url_must_use_the_site_sharing_host(site, base_url):
    settings = SecureEmbedSettings(site=site, embed_base_url=base_url, embed_credential="test-key")
    assert create_embed(settings, True)["url"].startswith(base_url + "?token=")


@pytest.mark.parametrize(
    "values",
    [
        {"embed_base_url": "https://p.datadoghq.com/sb/secure-embed/one"},
        {"embed_credential": "test-key"},
        {
            "embed_base_url": "https://malicious.test/sb/secure-embed/one",
            "embed_credential": "test-key",
        },
        {
            "embed_base_url": "https://p.datadoghq.com/sb/secure-embed/one?token=unsafe",
            "embed_credential": "test-key",
        },
        {
            "embed_base_url": "http://p.datadoghq.com/sb/secure-embed/one",
            "embed_credential": "test-key",
        },
        {
            "embed_base_url": "https://key@p.datadoghq.com/sb/secure-embed/one",
            "embed_credential": "test-key",
        },
        {
            "embed_base_url": "https://app.datadoghq.com/dash/shared/one",
            "embed_credential": "test-key",
        },
        {
            "embed_base_url": "https://p.datadoghq.com/dash/shared/one",
            "embed_credential": "test-key",
        },
        {
            "site": "datadoghq.eu",
            "embed_base_url": "https://p.datadoghq.com/sb/secure-embed/one",
            "embed_credential": "test-key",
        },
        {"site": "untrusted.test", "api_key": "test-key"},
    ],
)
def test_invalid_or_partial_configuration_fails_before_signing(values):
    with pytest.raises(ValidationError):
        SecureEmbedSettings(**values)


def test_local_embed_requires_explicit_opt_in_and_fixed_loopback_destination():
    base = "http://127.0.0.1:18007/dash/local"
    with pytest.raises(ValidationError):
        SecureEmbedSettings(embed_base_url=base, embed_credential="test-key")
    settings = SecureEmbedSettings(
        local_emulator_enabled=True, embed_base_url=base, embed_credential="test-key"
    )
    assert create_embed(settings, True)["url"].startswith(base + "?")
    for bad in [
        "http://localhost:18007/dash/local",
        "http://127.0.0.1:9999/dash/local",
        "https://untrusted.test/dash/local",
    ]:
        with pytest.raises(ValidationError):
            SecureEmbedSettings(
                local_emulator_enabled=True, embed_base_url=bad, embed_credential="test-key"
            )
