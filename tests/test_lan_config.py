"""Keep icon and invitation LAN exceptions exact and development-only."""

import pytest
from pydantic import ValidationError

from app.core.config import InvitationSettings, Settings


def runtime(settings, **values):
    return Settings(_env_file=None, database=settings.database, **values)


def test_invitation_requires_exact_lan_opt_in():
    url = "http://192.168.1.43:18008/invite"
    assert (
        str(InvitationSettings(allowed_lan_ipv4="192.168.1.43", landing_url=url).landing_url) == url
    )
    for allowed in ("", "192.168.1.36"):
        with pytest.raises(ValidationError):
            InvitationSettings(allowed_lan_ipv4=allowed, landing_url=url)


def test_icon_public_url_requires_exact_lan_opt_in(settings):
    values = {
        "cdn_upload_url": "http://cdn:8000/upload",
        "cdn_public_url": "http://192.168.1.43:18009/server-icons",
        "cdn_upload_credential": "local-test-only",
    }
    assert runtime(settings, cdn_allowed_lan_ipv4="192.168.1.43", **values)
    for allowed in ("", "192.168.1.36"):
        with pytest.raises(ValidationError):
            runtime(settings, cdn_allowed_lan_ipv4=allowed, **values)


@pytest.mark.parametrize(
    "address", ["127.0.0.1", "169.254.1.1", "0.0.0.0", "224.0.0.1", "invalid", "::1"]
)
def test_unusable_lan_address_is_rejected(address):
    with pytest.raises(ValidationError):
        InvitationSettings(allowed_lan_ipv4=address)


@pytest.mark.parametrize(
    "url",
    [
        "http://user:password@192.168.1.43/invite",
        "http://192.168.1.43/invite?query=1",
        "http://192.168.1.43/invite#fragment",
    ],
)
def test_lan_invitation_exception_preserves_bearer_safety(url):
    with pytest.raises(ValidationError):
        InvitationSettings(allowed_lan_ipv4="192.168.1.43", landing_url=url)


@pytest.mark.parametrize("environment", ["production", "render"])
@pytest.mark.parametrize("group", ["cdn", "invitations"])
def test_production_rejects_lan_opt_ins(settings, environment, group):
    values = (
        {"cdn_allowed_lan_ipv4": "192.168.1.43"}
        if group == "cdn"
        else {"invitations": InvitationSettings(allowed_lan_ipv4="192.168.1.43")}
    )
    with pytest.raises(ValidationError, match="local LAN"):
        runtime(
            settings, environment=environment, gateway={"service_credential": "test-only"}, **values
        )
