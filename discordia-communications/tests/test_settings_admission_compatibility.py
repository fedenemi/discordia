"""Keep existing navigation watches compatible with extended Servers admissions."""

from uuid import uuid4

import httpx
import pytest

from app.core.config import ServersSettings
from app.integrations.channel_access import (
    ChannelAccessUnavailable,
    HttpServersChannelAccessVerifier,
)


@pytest.mark.parametrize("revision", [None, "1", "9007199254740993", "9223372036854775807"])
async def test_navigation_admits_old_and_extended_settings_responses(revision):
    server, member, actor = uuid4(), uuid4(), uuid4()
    body = {
        "allowed": True,
        "server_id": str(server),
        "membership_id": str(member),
        "access_version": "7",
    }
    if revision is not None:
        body["settings_version"] = revision
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=body))
    ) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers", service_credential="test-only"),
            client=client,
        )
        decision = await verifier.get_navigation_membership(actor, server)
    assert decision.membership_id == member
    assert decision.access_version == "7"
    assert decision.settings_version == revision


@pytest.mark.parametrize(
    "fields",
    [
        *[
            {"settings_version": value}
            for value in [
                None,
                1,
                True,
                1.5,
                "",
                "0",
                "01",
                "+1",
                "-1",
                " 1",
                "1\n",
                "1.0",
                "١",
                "9223372036854775808",
            ]
        ],
        {"settings_version": "1", "unexpected": "field"},
    ],
)
async def test_present_invalid_settings_revision_is_unavailable_not_denial(fields):
    server = uuid4()
    body = {
        "allowed": True,
        "server_id": str(server),
        "membership_id": str(uuid4()),
        "access_version": "7",
        **fields,
    }
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=body))
    ) as client:
        verifier = HttpServersChannelAccessVerifier(
            ServersSettings(base_url="http://servers", service_credential="test-only"),
            client=client,
        )
        with pytest.raises(ChannelAccessUnavailable):
            await verifier.get_navigation_membership(uuid4(), server)
