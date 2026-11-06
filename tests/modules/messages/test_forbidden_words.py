"""Verify the current Servers snapshot and Unicode message policy."""

from uuid import uuid4

import httpx
import pytest

from app.core.config import ServersSettings
from app.integrations.forbidden_words import HttpForbiddenWordsProvider
from app.modules.messages.forbidden_words import MessageFilterUnavailable, contains_forbidden_word


@pytest.mark.parametrize(
    ("text", "words", "expected"),
    [
        ("El SOL brilla", ["sol"], True),
        ("solución", ["sol"], False),
        ("(SOL), sol_luna", ["sol"], True),
        ("cancio\u0301n", ["canción"], True),
        ("cancion", ["canción"], False),
        ("hola", [], False),
        ("sol\u0301", ["sol"], False),
        ("STRASSE", ["strasse"], True),
    ],
)
def test_complete_unicode_words(text, words, expected):
    assert contains_forbidden_word(text, words) is expected


@pytest.mark.asyncio
async def test_http_snapshot_uses_existing_settings_and_rejects_invalid():
    server_id = uuid4()
    responses = [
        {"server_id": str(server_id), "words": ["sol"], "forbidden_words_version": "1"},
        {"server_id": str(uuid4()), "words": [], "forbidden_words_version": "1"},
        {"server_id": str(server_id), "words": ["SOL"], "forbidden_words_version": "1"},
        {"server_id": str(server_id), "words": [], "forbidden_words_version": "0"},
    ]

    def handler(request):
        assert request.headers["x-service-authorization"] == "test-credential"
        assert request.extensions["timeout"]["read"] == 2
        assert request.url.path == f"/internal/v1/servers/{server_id}/forbidden-words"
        return httpx.Response(200, json=responses.pop(0))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = HttpForbiddenWordsProvider(
            ServersSettings(base_url="http://servers", service_credential="test-credential"), client
        )
        assert await provider.get_words(server_id) == ["sol"]
        for _ in range(3):
            with pytest.raises(MessageFilterUnavailable):
                await provider.get_words(server_id)


@pytest.mark.asyncio
async def test_http_failure_is_unavailable():
    def handler(request):
        raise httpx.ReadTimeout("timeout", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        provider = HttpForbiddenWordsProvider(ServersSettings(base_url="http://servers"), client)
        with pytest.raises(MessageFilterUnavailable):
            await provider.get_words(uuid4())
