"""Keep local LAN avatar URLs exact and unavailable in production."""

import pytest
from pydantic import ValidationError

from app.core.config import GatewayIngressSettings, LocalCdnSettings, Settings


def local_cdn(host="192.168.1.43", allowed="192.168.1.43"):
    return LocalCdnSettings(
        public_url=f"http://{host}:18009",
        upload_url="http://cdn:8000",
        upload_credential="local-test-only",
        allowed_lan_ipv4=allowed,
    )


def test_lan_origin_requires_exact_opt_in():
    assert local_cdn().configured
    for allowed in ("", "192.168.1.36"):
        with pytest.raises(ValueError):
            assert local_cdn(allowed=allowed).configured


@pytest.mark.parametrize(
    "address", ["127.0.0.1", "169.254.1.1", "0.0.0.0", "224.0.0.1", "invalid", "::1"]
)
def test_unusable_lan_address_is_rejected(address):
    with pytest.raises(ValidationError):
        local_cdn(allowed=address)


@pytest.mark.parametrize(
    "url",
    [
        "http://user:password@192.168.1.43:18009",
        "http://192.168.1.43:18009/path",
        "http://192.168.1.43:18009/?query=1",
        "http://192.168.1.43:18009/#fragment",
    ],
)
def test_lan_opt_in_does_not_remove_url_safety(url):
    cdn = LocalCdnSettings(
        public_url=url,
        upload_url="http://cdn:8000",
        upload_credential="local-test-only",
        allowed_lan_ipv4="192.168.1.43",
    )
    with pytest.raises(ValueError):
        assert cdn.configured


@pytest.mark.parametrize("environment", ["production", "render"])
def test_production_rejects_even_an_unused_lan_opt_in(settings, environment):
    with pytest.raises(ValueError, match="local LAN"):
        Settings(
            _env_file=None,
            database=settings.database,
            environment=environment,
            gateway=GatewayIngressSettings(service_credential="test-only"),
            cdn=LocalCdnSettings(allowed_lan_ipv4="192.168.1.43"),
        )
