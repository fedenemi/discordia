from uuid import uuid4

import httpx
import pytest
from pydantic import SecretStr

from app.core.config import InternalServiceIngressSettings, UsersSettings
from app.integrations.activity_preferences import HttpActivityPreferences, PreferencesUnavailable


@pytest.mark.asyncio
async def test_fetches_only_requested_preferences_and_accepts_missing_users():
    user, missing = uuid4(), uuid4()

    def respond(request):
        assert request.headers["X-Service-Authorization"] == "test-credential"
        return httpx.Response(
            200,
            json=[
                {
                    "user_id": str(user),
                    "activity_preference": "invisible",
                    "activity_preference_version": "2",
                }
            ],
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        adapter = HttpActivityPreferences(
            UsersSettings(base_url="http://users"),
            InternalServiceIngressSettings(credential=SecretStr("test-credential")),
            client,
        )
        assert await adapter.get([user, missing]) == {user: "invisible"}


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        [
            {
                "user_id": str(uuid4()),
                "activity_preference": "automatic",
                "activity_preference_version": "1",
            }
        ],
        [
            {
                "user_id": str(uuid4()),
                "activity_preference": "unknown",
                "activity_preference_version": "1",
            }
        ],
        {"unexpected": True},
    ],
)
async def test_invalid_response_is_unavailable(payload):
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=payload))
    ) as client:
        adapter = HttpActivityPreferences(
            UsersSettings(base_url="http://users"),
            InternalServiceIngressSettings(credential=SecretStr("test-credential")),
            client,
        )
        with pytest.raises(PreferencesUnavailable):
            await adapter.get([uuid4()])


@pytest.mark.parametrize("revision", ["0", "01", "1\n", "9223372036854775808", 1, None])
def test_preference_event_rejects_invalid_revision(revision):
    from pydantic import ValidationError

    from app.integrations.activity_preferences import PreferenceChangedEvent

    with pytest.raises(ValidationError):
        PreferenceChangedEvent.model_validate(
            {
                "id": str(uuid4()),
                "type": "users.activity_preference_changed.v1",
                "occurred_at": "2026-11-09T00:00:00Z",
                "payload": {
                    "user_id": str(uuid4()),
                    "activity_preference": "automatic",
                    "activity_preference_version": revision,
                },
            }
        )
