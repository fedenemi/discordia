"""Validate the membership-aware Servers boundary without real network dependencies."""

from uuid import uuid4

import httpx
import pytest

from app.core.config import ServersSettings
from app.integrations.channel_mentions import HttpChannelMentionDecisionsProvider
from app.modules.messages.mentions import (
    MentionsDeniedError,
    MentionsUnavailableError,
    MentionTarget,
)
from tests.mention_fixtures import recipient


@pytest.fixture
def provider_client():
    settings = ServersSettings(
        base_url="http://servers.internal",
        service_auth_header="X-Service-Authorization",
        service_credential="test-service-credential",
        timeout_seconds=2,
    )

    def build(handler):
        client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        return client, HttpChannelMentionDecisionsProvider(settings, client)

    return build


def decision(recipients):
    return {
        "targets": [{"kind": "everyone", "target_id": None, "decision": "allowed"}],
        "recipients": recipients,
    }


async def test_success_preserves_both_source_identities(provider_client):
    pair = recipient()
    user, server, channel = uuid4(), uuid4(), uuid4()

    async def handler(request):
        assert str(request.url) == "http://servers.internal/internal/v1/channel-mention-decisions"
        assert request.headers["X-Service-Authorization"] == "test-service-credential"
        payload = httpx.Response(200, content=request.content).json()
        assert payload == {
            "user_id": str(user),
            "server_id": str(server),
            "channel_id": str(channel),
            "targets": [{"kind": "everyone"}],
        }
        return httpx.Response(200, json=decision([{k: str(v) for k, v in pair.items()}]))

    client, provider = provider_client(handler)
    async with client:
        result = await provider.get_mention_decisions(
            user, server, channel, [MentionTarget(kind="everyone")]
        )
    assert [r.model_dump() for r in result.recipients] == [pair]


@pytest.mark.parametrize(
    "status,body,denied", [(404, {"allowed": False}, True), (404, {}, False), (500, {}, False)]
)
async def test_status_classification(provider_client, status, body, denied):
    client, provider = provider_client(lambda _: httpx.Response(status, json=body))
    async with client:
        with pytest.raises(MentionsDeniedError if denied else MentionsUnavailableError):
            await provider.get_mention_decisions(
                uuid4(), uuid4(), uuid4(), [MentionTarget(kind="everyone")]
            )


_PAIR = {k: str(v) for k, v in recipient().items()}
_INVALID = [
    {"targets": decision([])["targets"], "recipient_user_ids": [str(uuid4())]},
    {"targets": decision([])["targets"]},
    decision([_PAIR, _PAIR]),
    decision([_PAIR, {**_PAIR, "membership_id": str(uuid4())}]),
    decision([_PAIR, {**_PAIR, "user_id": str(uuid4())}]),
    decision([{k: str(v) for k, v in recipient().items()} for _ in range(1001)]),
    decision([{"user_id": _PAIR["user_id"]}]),
    {
        "targets": [{"kind": "user", "target_id": str(uuid4()), "decision": "allowed"}],
        "recipients": [],
    },
]
for field in ("user_id", "membership_id"):
    for bad in (None, 123, "bad", _PAIR[field].upper(), _PAIR[field].replace("-", "")):
        _INVALID.append(decision([{**_PAIR, field: bad}]))


@pytest.mark.parametrize("body", _INVALID)
async def test_malformed_or_ambiguous_audience_fails_closed(provider_client, body):
    client, provider = provider_client(lambda _: httpx.Response(200, json=body))
    async with client:
        with pytest.raises(MentionsUnavailableError):
            await provider.get_mention_decisions(
                uuid4(), uuid4(), uuid4(), [MentionTarget(kind="everyone")]
            )


async def test_timeout_fails_closed(provider_client):
    def handler(_):
        raise httpx.ReadTimeout("test timeout")

    client, provider = provider_client(handler)
    async with client:
        with pytest.raises(MentionsUnavailableError):
            await provider.get_mention_decisions(
                uuid4(), uuid4(), uuid4(), [MentionTarget(kind="everyone")]
            )
